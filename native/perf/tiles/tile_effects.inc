// SPDX-License-Identifier: GPL-3.0-or-later
// Based on Robert Nisipeanu's quad and edge shaders, idrive-apps 0855420.
const char *const kQuadVertexShader300 = R"(#version 300 es
in vec2 a_position;
uniform mat4 u_mvp;
out vec2 v_uv;
void main() {
    v_uv = vec2(a_position.x, 1.0 - a_position.y);
    gl_Position = u_mvp * vec4(a_position, 0.0, 1.0);
})";
static std::string edge_tile_shader()
{
    return std::string(crk::kTileShaderLibrary) + R"(uniform vec4 u_edge;
uniform vec2 u_look;
uniform float u_opacity;
in vec2 v_uv;
out vec4 o_color;
vec3 rgb_at(float px) {
    return tile_rgb(ivec2(clamp(floor(vec2(px, u_edge.x)), vec2(0.0), u_size - 1.0)));
}
void main() {
    float d = mix(u_edge.y, u_edge.z, v_uv.y);
    float x = v_uv.x * u_size.x;
    float s = u_look.y;
    vec3 c;
    if (s <= 0.0) {
        c = rgb_at(x);
    } else {
        c = 0.20416369 * rgb_at(x)
          + 0.18017382 * (rgb_at(x - 0.5 * s) + rgb_at(x + 0.5 * s))
          + 0.12383154 * (rgb_at(x - 1.0 * s) + rgb_at(x + 1.0 * s))
          + 0.06628225 * (rgb_at(x - 1.5 * s) + rgb_at(x + 1.5 * s))
          + 0.02763055 * (rgb_at(x - 2.0 * s) + rgb_at(x + 2.0 * s));
    }
    float dim = u_look.x > 0.0 ? max(0.25, 1.0 - max(d, 0.0) / u_look.x) : 1.0;
    float a = d >= 0.0 ? 1.0 : clamp(1.0 + d / max(u_edge.w, 1.0), 0.0, 1.0);
    o_color = vec4(c * dim, a * u_opacity);
})";
}
static std::string cockpit_tile_mask() {
    return std::string(crk::kTileShaderLibrary) + R"msk(uniform vec4 u_mask; uniform vec2 u_mask_sz; uniform float u_opacity; in vec2 v_uv; out vec4 o_color;
float smin_m(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

void main(){ vec3 c=tile_rgb(ivec2(clamp(floor(v_uv*u_size),vec2(0.),u_size-1.)));
float ma = 1.0;
    if (u_mask.x > 0.5) {
        float wx = u_mask.z + v_uv.x * u_mask_sz.x;
        float wy = u_mask.w + v_uv.y * u_mask_sz.y;
        float ax = abs(wx - 960.0);
        float fPx = clamp(u_mask.y > 1.0 ? u_mask.y : 52.0, 28.0, 160.0);
        if (u_mask.x < 1.5) {
            if (ax < 620.0 - fPx * 1.4 && wy > 112.0 + fPx * 1.2 && wy < 598.0 - fPx) {
                ma = 1.0;
            } else {
                float halfW;
                float invSec;
                if (wy <= 360.0) {
                    float u = clamp((360.0 - wy) * (1.0 / 237.0), 0.0, 1.4);
                    halfW = 808.0 + u * (-42.11 + u * (-230.84 + u * (172.68 - 157.64 * u)));
                    invSec = clamp(0.9935 + u * (-0.4654 - 0.1617 * u), 0.25, 1.0);
                } else {
                    float v = clamp((wy - 360.0) * (1.0 / 239.0), 0.0, 1.4);
                    halfW = 808.0 + v * (-30.44 + v * (-144.06 + 18.44 * v));
                    invSec = clamp(1.0045 + v * (-0.3488 + 0.0061 * v), 0.60, 1.0);
                }
                float sdSide = (ax - halfW) * invSec;
                float tTop = clamp(ax * (1.0 / 560.0), 0.0, 1.4);
                float topY = 86.0 + 26.0 * tTop * tTop;
                float sdTop = topY - wy;
                float tBot = clamp(ax * (1.0 / 560.0), 0.0, 1.0);
                float botY = 606.0 - 8.0 * tBot * tBot;
                float sdBot = wy - botY;
                float luma = dot(c, vec3(0.299, 0.587, 0.114));
                float dayBoost = smoothstep(0.60, 0.90, luma);
                float fSide = fPx * (1.0 + 0.35 * dayBoost);
                float fTop = clamp(fPx * (0.85 + 0.25 * dayBoost), 24.0, 92.0);
                float fBot = clamp(fPx * 0.85, 28.0, 64.0);
                float nd = -smin_m(-(sdSide / fSide), -(sdTop / fTop), 0.45);
                nd = -smin_m(-nd, -(sdBot / fBot), 0.45);
                ma = 1.0 - smoothstep(-1.0, 0.0, nd);
                ma = ma * (1.0 - 0.35 * dayBoost * (1.0 - ma));
            }
        } else {
            float dy = (wy - 360.0) / 248.0;
            float sdTop = 112.0 - wy;
            float sdBot = wy - 608.0;
            float fC = clamp(fPx * 0.85, 24.0, 88.0);
            float aDy = sqrt(dy * dy + 0.025);
            float halfW = 560.0 - 220.0 * aDy;
            float dHalf = (-220.0 * (dy / aDy)) / 248.0;
            float sdSide = (ax - halfW) / sqrt(1.0 + dHalf * dHalf);
            float sd = -smin_m(-sdSide, -sdTop, 30.0);
            sd = -smin_m(-sd, -sdBot, 30.0);
            ma = 1.0 - smoothstep(-fC, 0.0, sd);
        }
        if (ma <= 0.002) discard;
    }

 o_color=vec4(c,u_opacity*ma);
})msk";
}
