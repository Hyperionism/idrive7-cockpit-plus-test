from pathlib import Path
p=Path.cwd()
b=Path(__file__).resolve().parent
source=(p/'test/map_feed_test.cpp').read_text().replace('int main(int argc, char **argv)','int original_map_feed_main(int argc, char **argv)')
producer=(p/'test/video_producer_test.cpp').read_text()
helper=producer[producer.index('static int joins, leaves;'):producer.index('/* A picture the producer hands out')]
helper=helper.replace('static int64_t now_ms()', 'static int64_t e2e_now()').replace('static VideoConfig config(unsigned picture_fps)','VideoConfig fusion_config(unsigned picture_fps)')
rtp=producer[producer.index('static unsigned long long decoded('):producer.index('static void over_udp()')]
rtp=rtp.replace('unsigned long long decoded(', 'unsigned long long e2e_decoded(').replace('return now_ms();','return e2e_now();')
source+='\n#include <fcntl.h>\n#include <arpa/inet.h>\n#include <netinet/in.h>\n#include <sys/socket.h>\n#include <chrono>\n#include <thread>\n#include "fake_va.h"\n#include "video_producer.h"\n'+helper+rtp+'\n#include <iostream>\n'+(b/'driver.inc').read_text()+(b/'e2e.inc').read_text()
(p/'test/fusion_e2e.cpp').write_text(source)

c=p.parent/'cluster-render'
s=(c/'test/tile_gl_check.cpp').read_text()
s=s.replace('#include "graph.h"','#include "graph.h"\n#include "video_layer.h"\n#include <cmath>')
s=s.replace('    gl<void (*)(int, int, int, int)>("glViewport")(0, 0, (int)vw, (int)vh);','    gl<void (*)(float,float,float,float)>("glClearColor")(0,0,0,0);\n    gl<void (*)(unsigned)>("glClear")(0x4000);\n    gl<void (*)(int, int, int, int)>("glViewport")(0, 0, (int)vw, (int)vh);')
i=s.index('int main()');s=s[:i]+(b/'mask.inc').read_text()+'\n'+s[i:]
s=s.replace('    const uint32_t sizes[][2]', '    fusion_mask_gl();\n    const uint32_t sizes[][2]',1)
(c/'test/fusion_mask_gl.cpp').write_text(s)
