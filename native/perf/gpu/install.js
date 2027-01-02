// SPDX-License-Identifier: GPL-3.0-only
'use strict';
module.exports = (edit,copy) => {
  copy('hud_gpu.h','src/hud_gpu.h');
  copy('day.frag','src/hud_day.inc');
  edit('src/hud_day.inc',r=>{
    r('#version 100','R"hud(#version 100');
    r('gl_FragColor=vec4(q(val),0.,0.,1.);\n}', 'gl_FragColor=vec4(q(val),0.,0.,1.);\n}\n)hud"');
  });
  edit('src/atlas_scale.cpp',r=>{
    r('#include "atlas_scale.h"','#include "atlas_scale.h"\n#include "hud_gpu.h"');
    r('        pure_min_filter_2d(Y, ws.p_tmp.data(), ws.min_y4.data(), w, h, 4, 4);',`        // Keep the existing sky/route classification and corner coverage.
        if (bits_ == 2 && w <= 288 && h <= 288 &&
            hudgpu::day(d, w, h, ws.warm_grid.data(), pure_sky_strength_)) return true;
        pure_min_filter_2d(Y, ws.p_tmp.data(), ws.min_y4.data(), w, h, 4, 4);`);
  });
  edit('Makefile',r=>{
    r('$(BUILD)/host/map_feed_test: $(call objs,$(MF_SRC),$(MF))\n\t$(CXX) $(CXXFLAGS) -o $@ $^ -lpthread',
      '$(BUILD)/host/map_feed_test: $(call objs,$(MF_SRC),$(MF))\n\t$(CXX) $(CXXFLAGS) -o $@ $^ -lpthread -ldl');
    r('test/atlas_scale_test.cpp src/atlas_scale.cpp $(KIT)/yuv_atlas.cpp -lpthread','test/atlas_scale_test.cpp src/atlas_scale.cpp $(KIT)/yuv_atlas.cpp -lpthread -ldl');
  });
};
