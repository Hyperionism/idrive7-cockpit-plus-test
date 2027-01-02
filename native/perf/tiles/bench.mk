bench: $(CORE_OBJ)
	$(CXX) $(HOSTINC) -Itest -std=c++14 -O2 "$(BENCH)/replay.cpp" $(CORE_OBJ) -lpthread -ldl -o build/host/tile_replay
