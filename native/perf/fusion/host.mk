# SPDX-License-Identifier: GPL-3.0-only
# Use exactly the upstream host sources plus the real service CLI and the AVB stub.
FUSION_COMMON = $(sort $(filter-out test/video_producer_test.cpp test/map_feed_test.cpp,$(VP_SRC) $(MF_SRC)))
FUSION_SERVICE = src/main.cpp src/alt_screen.cpp src/keyframe_ask.cpp src/refused.cpp src/control.cpp src/guide_setting.cpp src/turn_card_setting.cpp src/route_box.cpp src/guidance_hook.cpp src/guidance_link.cpp src/keys.cpp src/map_state.cpp src/opt_in.cpp src/picture_share.cpp ../cluster-render/src/config.cpp ../cluster-render/src/head_unit.cpp
HOST_FLAGS += -DCOCKPIT_FUSION_TEST
$(eval $(call host_test,fusion_e2e,test/fusion_e2e.cpp $(FUSION_COMMON),-ldl))
$(eval $(call host_test,fusion_service,test/host_avb_stub.cpp $(sort $(FUSION_SERVICE) $(FUSION_COMMON)),-ldl))
$(eval $(call host_test,fusion_mask,$(CR)/test/fusion_mask_gl.cpp $(filter $(CR)/%,$(FUSION_COMMON)),-ldl))
fusion: $(addprefix build/host/,fusion_e2e_test fusion_service_test fusion_mask_test decoder_test map_feed_test video_producer_test keys_test atlas_scale_test guidance_hook_test)
