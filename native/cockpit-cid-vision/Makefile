CXX ?= g++
CXXFLAGS ?= -std=c++14 -O2 -Wall -Wextra -pthread

.PHONY: all test clean

all: cockpit-cid-vision

cockpit-cid-vision: main.cpp vision_core.cpp vision_core.h
	$(CXX) $(CXXFLAGS) -o $@ main.cpp vision_core.cpp

test_vision_core: test_vision_core.cpp vision_core.cpp vision_core.h
	$(CXX) $(CXXFLAGS) -o $@ test_vision_core.cpp vision_core.cpp

test: test_vision_core
	./test_vision_core

clean:
	rm -f cockpit-cid-vision test_vision_core
