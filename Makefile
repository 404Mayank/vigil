CFLAGS ?= -O2 -Wall -Wextra

all: build/vigil-hold

# Several sessions may build at once, so the finished file is moved into place.
build/vigil-hold: src/vigil-hold.c
	@mkdir -p build
	$(CC) $(CFLAGS) $< -o $@.$$$$ -lsystemd && mv $@.$$$$ $@

XML = $(shell pkg-config --variable=pkgdatadir wayland-protocols)/staging/ext-idle-notify/ext-idle-notify-v1.xml

build/idle-probe: tests/idle-probe.c
	@mkdir -p build
	wayland-scanner client-header $(XML) build/ext-idle-notify-v1.h
	wayland-scanner private-code $(XML) build/ext-idle-notify-v1.c
	$(CC) $(CFLAGS) -Wno-unused-parameter -Ibuild $< build/ext-idle-notify-v1.c -o $@ -lwayland-client

live: build/vigil-hold build/idle-probe
	tests/live.sh

.PHONY: all live
