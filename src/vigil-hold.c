// Holds the compositor's org.freedesktop.ScreenSaver inhibitor until stdin closes,
// letting go while DIR/off exists. The compositor also drops the inhibitor when
// this process leaves the bus, however it dies.
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/inotify.h>
#include <systemd/sd-bus.h>
#include <unistd.h>

static sd_bus *bus;
static uint32_t cookie;
static int held;

static int call(const char *method, sd_bus_message **reply, const char *types, ...) {
    sd_bus_error error = SD_BUS_ERROR_NULL;
    va_list args;
    va_start(args, types);
    int r = sd_bus_call_methodv(bus, "org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver",
                                "org.freedesktop.ScreenSaver", method, &error, reply, types, args);
    va_end(args);
    if (r < 0)
        fprintf(stderr, "%s\n", error.message ? error.message : strerror(-r));
    return r;
}

static int set_held(int want) {
    if (want == held)
        return 0;
    int r;
    if (want) {
        sd_bus_message *reply = NULL;
        r = call("Inhibit", &reply, "ss", "vigil", "Claude Code is working");
        if (r >= 0)
            r = sd_bus_message_read(reply, "u", &cookie);
        sd_bus_message_unref(reply);
    } else {
        r = call("UnInhibit", NULL, "u", cookie);
    }
    held = want;
    return r;
}

int main(int argc, char **argv) {
    if (argc != 2 || chdir(argv[1]) < 0) {
        fprintf(stderr, "usage: vigil-hold DIR\n");
        return 2;
    }
    int r = sd_bus_open_user(&bus);
    if (r < 0) {
        fprintf(stderr, "session bus: %s\n", strerror(-r));
        return 1;
    }

    // Watching starts before the first look at the switch, so no change is missed.
    int watch = inotify_init1(IN_CLOEXEC);
    if (watch < 0 || inotify_add_watch(watch, ".", IN_CREATE | IN_DELETE) < 0) {
        perror("inotify");
        return 1;
    }
    if (set_held(access("off", F_OK) != 0) < 0)
        return 1;
    puts("ready");
    fflush(stdout);

    char buffer[4096];
    struct pollfd fds[] = {{STDIN_FILENO, POLLIN, 0}, {watch, POLLIN, 0}};
    while (poll(fds, 2, -1) > 0) {
        if (fds[0].revents && read(STDIN_FILENO, buffer, sizeof buffer) <= 0)
            break;
        if (fds[1].revents) {
            if (read(watch, buffer, sizeof buffer) < 0 || set_held(access("off", F_OK) != 0) < 0)
                return 1;
        }
    }
    return 0;
}
