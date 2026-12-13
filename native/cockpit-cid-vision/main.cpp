// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Hyperionism (ID7 Cockpit+ Contributors)
//
// On-demand CID screen vision daemon for BMW iDrive 7.
// Captures raw 1920x720 BGRA32 frames from winston-grabber (--pipeline=rgb,file)
// via FIFO using posix_spawn with XDG_RUNTIME_DIR=/run/wayland and clean signal
// mask. Stays completely dormant (0% CPU) until control.json requests capture.

#include "vision_core.h"

#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <fcntl.h>
#include <poll.h>
#include <spawn.h>
#include <string>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

extern char **environ;

namespace {

constexpr uint32_t kCidW = 1920;
constexpr uint32_t kCidH = 720;
// BMW MGU winston-grabber --pipeline=rgb,file outputs 4-byte BGRA frames!
constexpr size_t kFrameBytesBgra = (size_t)kCidW * kCidH * 4;
constexpr int64_t kDeadmanMs = 15000;

volatile sig_atomic_t gStop = 0;

void onSignal(int) {
    gStop = 1;
}

int64_t nowMs() {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

int64_t wallMs() {
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

bool readFileStr(const std::string &path, std::string *out, time_t *mtimeOut = nullptr) {
    struct stat st;
    if (::stat(path.c_str(), &st) != 0) return false;
    if (mtimeOut) *mtimeOut = st.st_mtime;
    FILE *fp = std::fopen(path.c_str(), "rb");
    if (!fp) return false;
    out->clear();
    char buf[4096];
    size_t n;
    while ((n = std::fread(buf, 1, sizeof(buf), fp)) > 0) {
        out->append(buf, n);
        if (out->size() > 65536) break;
    }
    std::fclose(fp);
    return true;
}

bool writeAtomic(const std::string &path, const void *data, size_t len) {
    const std::string tmp = path + ".tmp";
    FILE *fp = std::fopen(tmp.c_str(), "wb");
    if (!fp) return false;
    const size_t w = len > 0 ? std::fwrite(data, 1, len, fp) : 0;
    std::fclose(fp);
    if (w != len) {
        ::unlink(tmp.c_str());
        return false;
    }
    ::chmod(tmp.c_str(), 0644);
    return ::rename(tmp.c_str(), path.c_str()) == 0;
}

bool jsonBool(const std::string &s, const char *key, bool defVal) {
    const std::string pat = std::string("\"") + key + "\"";
    size_t p = s.find(pat);
    if (p == std::string::npos) return defVal;
    p = s.find(':', p + pat.size());
    if (p == std::string::npos) return defVal;
    p++;
    while (p < s.size() && (s[p] == ' ' || s[p] == '\t' || s[p] == '\n' || s[p] == '\r')) p++;
    if (s.compare(p, 4, "true") == 0) return true;
    if (s.compare(p, 5, "false") == 0) return false;
    return defVal;
}

bool parseRoiObj(const std::string &s, const char *key, cockpit_vision::RoiPct *roi) {
    const std::string pat = std::string("\"") + key + "\"";
    size_t p = s.find(pat);
    if (p == std::string::npos) return false;
    size_t b0 = s.find('{', p + pat.size());
    size_t b1 = b0 != std::string::npos ? s.find('}', b0) : std::string::npos;
    if (b0 == std::string::npos || b1 == std::string::npos) return false;
    const std::string sub = s.substr(b0, b1 - b0 + 1);
    auto readNum = [&](const char *k, float &dst) {
        const std::string kp = std::string("\"") + k + "\"";
        size_t q = sub.find(kp);
        if (q == std::string::npos) return;
        q = sub.find(':', q + kp.size());
        if (q == std::string::npos) return;
        dst = (float)std::strtod(sub.c_str() + q + 1, nullptr);
    };
    readNum("x", roi->x);
    readNum("y", roi->y);
    readNum("w", roi->w);
    readNum("h", roi->h);
    return true;
}

struct ControlState {
    bool active = false;
    bool needLane = true;
    bool needJunction = true;
    bool calibrate = false;
};

struct ControlTracker {
    time_t lastMtime = 0;
    std::string lastBody;
    int64_t lastSeenMonoMs = 0;
    bool everSeen = false;
};

ControlState readControl(const std::string &shmDir, int64_t monoNowMs, ControlTracker *tracker) {
    ControlState c;
    std::string body;
    time_t mt = 0;
    if (!readFileStr(shmDir + "/control.json", &body, &mt)) {
        if (tracker) tracker->everSeen = false;
        return c;
    }
    // Use CLOCK_MONOTONIC for dead-man's switch so GPS/NTP wall-clock jumps never kill or stick grabber!
    if (tracker) {
        if (!tracker->everSeen || mt != tracker->lastMtime || body != tracker->lastBody) {
            tracker->everSeen = true;
            tracker->lastMtime = mt;
            tracker->lastBody = body;
            tracker->lastSeenMonoMs = monoNowMs;
        } else if (monoNowMs - tracker->lastSeenMonoMs > kDeadmanMs) {
            return c;  // dead-man's switch expired (monotonic)
        }
    }
    c.active = jsonBool(body, "active", false);
    c.needLane = jsonBool(body, "needLane", true);
    c.needJunction = jsonBool(body, "needJunction", true);
    c.calibrate = jsonBool(body, "calibrate", false);
    return c;
}

void reloadConfigIfChanged(cockpit_vision::VisionConfig *cfg, time_t *lastMtime) {
    static const char *const kCfgPaths[] = {
        "/var/opt/cockpit-fullview/vision_config.json",
        "/data/cockpit-vision-config.json"
    };
    for (size_t i = 0; i < 2; i++) {
        struct stat st;
        if (::stat(kCfgPaths[i], &st) != 0) continue;
        if (st.st_mtime == *lastMtime) return;
        std::string body;
        if (!readFileStr(kCfgPaths[i], &body)) continue;
        *lastMtime = st.st_mtime;
        parseRoiObj(body, "laneUpper", &cfg->laneUpper);
        parseRoiObj(body, "laneUpperShifted", &cfg->laneUpperShifted);
        parseRoiObj(body, "laneLower", &cfg->laneLower);
        parseRoiObj(body, "laneDashboard", &cfg->laneDashboard);
        parseRoiObj(body, "junction3d", &cfg->junction3d);
        parseRoiObj(body, "junction3dDashboard", &cfg->junction3dDashboard);
        cfg->laneEnabled = jsonBool(body, "laneEnabled", true);
        cfg->junctionEnabled = jsonBool(body, "junctionEnabled", true);
        return;
    }
}

std::string serializeLanesJson(const std::vector<cockpit_vision::ParsedLane> &lanes) {
    std::string out = "[";
    for (size_t i = 0; i < lanes.size(); i++) {
        if (i > 0) out += ",";
        out += "{\"hi\":";
        out += lanes[i].hi ? "true" : "false";
        out += ",\"follows\":[";
        for (size_t j = 0; j < lanes[i].follows.size(); j++) {
            if (j > 0) out += ",";
            out += "\"" + lanes[i].follows[j] + "\"";
        }
        out += "],\"others\":[";
        for (size_t j = 0; j < lanes[i].others.size(); j++) {
            if (j > 0) out += ",";
            out += "\"" + lanes[i].others[j] + "\"";
        }
        out += "]}";
    }
    out += "]";
    return out;
}

void writeStateJson(const std::string &shmDir, uint64_t rev, bool grabberAlive,
                    const cockpit_vision::LaneResult &lane,
                    const cockpit_vision::JunctionResult &junc,
                    int64_t previewTs, uint64_t framesRead, const char *sideName) {
    const std::string appName = lane.appName.empty() ? "unknown" : lane.appName;
    const std::string lanesJson = lane.active ? serializeLanesJson(lane.lanes) : "[]";
    char head[1024];
    std::snprintf(
        head, sizeof(head),
        "{\"rev\":%llu,\"ts\":%lld,\"grabberAlive\":%s,\"frames\":%llu,\"side\":\"%s\",\"app\":\"%s\","
        "\"lane\":{\"active\":%s,\"w\":%u,\"h\":%u,\"hash\":\"%016llx\",\"roi\":\"%s\",\"lanes\":",
        (unsigned long long)rev,
        (long long)wallMs(),
        grabberAlive ? "true" : "false",
        (unsigned long long)framesRead,
        sideName ? sideName : "unknown",
        appName.c_str(),
        lane.active ? "true" : "false",
        lane.img.w, lane.img.h,
        (unsigned long long)lane.img.hash,
        lane.roiName.c_str()
    );
    char tail[512];
    std::snprintf(
        tail, sizeof(tail),
        "},\"junction\":{\"active\":%s,\"w\":%u,\"h\":%u,\"hash\":\"%016llx\",\"roi\":\"%s\"},"
        "\"previewTs\":%lld}\n",
        junc.active ? "true" : "false",
        junc.img.w, junc.img.h,
        (unsigned long long)junc.img.hash,
        junc.roiName.c_str(),
        (long long)previewTs
    );
    const std::string payload = std::string(head) + lanesJson + std::string(tail);
    writeAtomic(shmDir + "/state.json", payload.data(), payload.size());
}

class GrabberProc {
public:
    GrabberProc() = default;
    ~GrabberProc() { stop(); }

    bool running() const { return pid_ > 0 && fd_ >= 0; }
    int fd() const { return fd_; }

    bool start(const std::string &fifoPath) {
        stop();
        fifoPath_ = fifoPath;
        ::unlink(fifoPath_.c_str());
        if (::mkfifo(fifoPath_.c_str(), 0600) != 0 && errno != EEXIST) {
            return false;
        }
        // Hold O_RDWR so open() never blocks and child crash is detected by waitpid
        fd_ = ::open(fifoPath_.c_str(), O_RDWR | O_NONBLOCK | O_CLOEXEC);
        if (fd_ < 0) return false;

        std::string xdg = "XDG_RUNTIME_DIR=/run/wayland";
        std::string wdisp = "WAYLAND_DISPLAY=wayland-0";
        std::vector<char *> envp;
        for (char **e = environ; e && *e; e++) {
            if (std::strncmp(*e, "XDG_RUNTIME_DIR=", 16) != 0 &&
                std::strncmp(*e, "WAYLAND_DISPLAY=", 16) != 0) {
                envp.push_back(*e);
            }
        }
        envp.push_back(const_cast<char *>(xdg.c_str()));
        envp.push_back(const_cast<char *>(wdisp.c_str()));
        envp.push_back(nullptr);

        const char *bin = "/usr/bin/winston-grabber";
        char *argv[] = {
            const_cast<char *>(bin),
            const_cast<char *>("--screen=center"),
            const_cast<char *>("--geometry=1920x720"),
            const_cast<char *>("--fps=2"),
            const_cast<char *>("--num-frames=0"),
            const_cast<char *>("--pipeline=rgb,file"),
            const_cast<char *>(fifoPath_.c_str()),
            nullptr
        };

        posix_spawn_file_actions_t fa;
        posix_spawnattr_t at;
        posix_spawn_file_actions_init(&fa);
        posix_spawnattr_init(&at);
        // Suppress per-frame libdrm output on stdout/stderr
        for (int i = 0; i < 3; i++) {
            posix_spawn_file_actions_addopen(&fa, i, "/dev/null", O_RDWR, 0);
        }
        sigset_t emptyMask;
        sigemptyset(&emptyMask);
        posix_spawnattr_setsigmask(&at, &emptyMask);
        posix_spawnattr_setflags(&at, POSIX_SPAWN_SETSIGMASK);

        pid_t pid = -1;
        const int err = ::posix_spawn(&pid, bin, &fa, &at, argv, envp.data());
        posix_spawn_file_actions_destroy(&fa);
        posix_spawnattr_destroy(&at);
        if (err != 0 || pid <= 0) {
            ::close(fd_);
            fd_ = -1;
            return false;
        }
        pid_ = pid;
        return true;
    }

    void stop() {
        if (fd_ >= 0) {
            ::close(fd_);
            fd_ = -1;
        }
        if (pid_ > 0) {
            ::kill(pid_, SIGTERM);
            for (int i = 0; i < 15; i++) {
                int st = 0;
                if (::waitpid(pid_, &st, WNOHANG) == pid_) {
                    pid_ = -1;
                    break;
                }
                ::usleep(30000);
            }
            if (pid_ > 0) {
                ::kill(pid_, SIGKILL);
                int st = 0;
                ::waitpid(pid_, &st, 0);
                pid_ = -1;
            }
        }
        if (!fifoPath_.empty()) {
            ::unlink(fifoPath_.c_str());
        }
    }

    bool checkAlive() {
        if (pid_ <= 0) return false;
        int st = 0;
        const pid_t r = ::waitpid(pid_, &st, WNOHANG);
        if (r == pid_) {
            pid_ = -1;
            if (fd_ >= 0) { ::close(fd_); fd_ = -1; }
            return false;
        }
        return true;
    }

private:
    pid_t pid_ = -1;
    int fd_ = -1;
    std::string fifoPath_;
};

}  // namespace

int main(int argc, char **argv) {
    std::signal(SIGINT, onSignal);
    std::signal(SIGTERM, onSignal);
    std::signal(SIGPIPE, SIG_IGN);
    ::umask(0);

    std::string shmDir = "/dev/shm/cockpit-vision";
    for (int i = 1; i + 1 < argc; i++) {
        if (std::strcmp(argv[i], "--shm") == 0) shmDir = argv[++i];
    }
    ::mkdir(shmDir.c_str(), 01777);
    ::chmod(shmDir.c_str(), 01777);

    cockpit_vision::VisionConfig cfg;
    time_t cfgMtime = 0;
    reloadConfigIfChanged(&cfg, &cfgMtime);

    cockpit_vision::VisionPipeline pipeline;
    GrabberProc grabber;
    ControlTracker ctrlTracker;

    // On-demand 1920x720 BGRA32 frame buffer: allocated only while grabbing, released (0 B) when dormant
    std::vector<uint8_t> frameBuf;
    std::vector<uint8_t> previewBuf;
    size_t frameOff = 0;
    int64_t partialFrameStartMs = 0;
    int64_t lastHealthCheckMs = 0;

    uint64_t rev = 0;
    uint64_t framesRead = 0;
    uint64_t lastLaneHash = 0;
    uint64_t lastJuncHash = 0;
    bool lastLaneActive = false;
    bool lastJuncActive = false;
    int64_t lastCtrlCheck = 0;
    int64_t lastStateWriteMs = 0;
    int64_t lastPreviewMs = 0;
    int64_t lastPreviewTs = 0;
    int64_t lastRetryMs = 0;
    ControlState ctrl;

    writeStateJson(shmDir, ++rev, false, cockpit_vision::LaneResult(), cockpit_vision::JunctionResult(), 0, framesRead, "unknown");

    while (!gStop) {
        const int64_t now = nowMs();
        if (now - lastCtrlCheck >= 250) {
            lastCtrlCheck = now;
            ctrl = readControl(shmDir, now, &ctrlTracker);
            reloadConfigIfChanged(&cfg, &cfgMtime);
        }

        const bool wantGrab = ctrl.active || ctrl.calibrate;
        if (!wantGrab) {
            if (grabber.running() || !frameBuf.empty()) {
                grabber.stop();
                pipeline.reset();
                frameOff = 0;
                partialFrameStartMs = 0;
                std::vector<uint8_t>().swap(frameBuf);
                std::vector<uint8_t>().swap(previewBuf);
                lastLaneActive = false;
                lastJuncActive = false;
                lastLaneHash = 0;
                lastJuncHash = 0;
                writeStateJson(shmDir, ++rev, false, cockpit_vision::LaneResult(), cockpit_vision::JunctionResult(), lastPreviewTs, framesRead, "unknown");
                lastStateWriteMs = now;
            }
            ::usleep(120000);
            continue;
        }

        if (!grabber.running() || !grabber.checkAlive()) {
            if (now - lastRetryMs >= 3000) {
                lastRetryMs = now;
                frameOff = 0;
                partialFrameStartMs = 0;
                if (frameBuf.size() != kFrameBytesBgra) {
                    frameBuf.resize(kFrameBytesBgra);
                }
                if (grabber.start(shmDir + "/cid.fifo")) {
                    writeStateJson(shmDir, ++rev, true, cockpit_vision::LaneResult(), cockpit_vision::JunctionResult(), lastPreviewTs, framesRead, "unknown");
                    lastStateWriteMs = now;
                }
            } else {
                ::usleep(100000);
            }
            continue;
        }

        struct pollfd pfd;
        pfd.fd = grabber.fd();
        pfd.events = POLLIN;
        pfd.revents = 0;
        const int pr = ::poll(&pfd, 1, 250);
        if (pr <= 0 || !(pfd.revents & POLLIN)) {
            if (now - lastHealthCheckMs >= 1000) {
                lastHealthCheckMs = now;
                if (!grabber.checkAlive()) {
                    frameOff = 0;
                    partialFrameStartMs = 0;
                } else if (frameOff > 0 && partialFrameStartMs > 0 && (now - partialFrameStartMs > 3000)) {
                    // Partial frame stalled >3s: reset frame alignment and restart grabber
                    frameOff = 0;
                    partialFrameStartMs = 0;
                    grabber.stop();
                }
            }
            continue;
        }

        const ssize_t n = ::read(grabber.fd(), frameBuf.data() + frameOff, kFrameBytesBgra - frameOff);
        if (n <= 0) {
            if (n < 0 && (errno == EAGAIN || errno == EINTR)) continue;
            frameOff = 0;
            partialFrameStartMs = 0;
            grabber.stop();
            continue;
        }
        if (frameOff == 0) partialFrameStartMs = now;
        frameOff += (size_t)n;
        if (frameOff < kFrameBytesBgra) continue;
        frameOff = 0;
        partialFrameStartMs = 0;
        framesRead++;

        // Complete 1920x720 BGRA32 frame received
        cockpit_vision::LaneResult lane;
        cockpit_vision::JunctionResult junc;
        int detectedSide = 0;
        pipeline.processFrame(frameBuf.data(), kCidW, kCidH, cockpit_vision::PixelFormat::BGRA32,
                              cfg, ctrl.active && ctrl.needLane, ctrl.active && ctrl.needJunction,
                              &lane, &junc, &detectedSide);
        const char *sideName = detectedSide == 2 ? "right" : (detectedSide == 1 ? "left" : "unknown");

        bool stateDirty = false;
        if (lane.active != lastLaneActive || (lane.active && lane.img.hash != lastLaneHash)) {
            if (lane.active) {
                writeAtomic(shmDir + "/lane.rgba", lane.img.rgba.data(), lane.img.rgba.size());
                lastLaneHash = lane.img.hash;
            } else {
                lastLaneHash = 0;
            }
            lastLaneActive = lane.active;
            stateDirty = true;
        }
        if (junc.active != lastJuncActive || (junc.active && junc.img.hash != lastJuncHash)) {
            if (junc.active) {
                writeAtomic(shmDir + "/junction.rgba", junc.img.rgba.data(), junc.img.rgba.size());
                lastJuncHash = junc.img.hash;
            } else {
                lastJuncHash = 0;
            }
            lastJuncActive = junc.active;
            stateDirty = true;
        }

        if (ctrl.calibrate && now - lastPreviewMs >= 1000) {
            lastPreviewMs = now;
            cockpit_vision::makePreviewRgb24(frameBuf.data(), kCidW, kCidH,
                                             cockpit_vision::PixelFormat::BGRA32,
                                             640, 240, &previewBuf);
            if (writeAtomic(shmDir + "/cid_preview.rgb", previewBuf.data(), previewBuf.size())) {
                lastPreviewTs = wallMs();
                stateDirty = true;
            }
        }

        // Write immediately on change, or heartbeat every 3s while active so OEM lane injector never expires
        if (stateDirty || (now - lastStateWriteMs >= 3000)) {
            writeStateJson(shmDir, ++rev, true, lane, junc, lastPreviewTs, framesRead, sideName);
            lastStateWriteMs = now;
        }
    }

    grabber.stop();
    return 0;
}
