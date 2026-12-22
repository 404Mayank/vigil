// Prints when the seat goes idle for 2 s. "normal" obeys inhibitors, as swayidle
// does; "input-only" ignores them, so it tells typing from inhibiting.
#include <stdio.h>
#include <string.h>
#include <wayland-client.h>
#include "ext-idle-notify-v1.h"

static struct wl_seat *seat;
static struct ext_idle_notifier_v1 *notifier;

static void idled(void *name, struct ext_idle_notification_v1 *n) { printf("%s idle\n", (char *)name); }
static void resumed(void *name, struct ext_idle_notification_v1 *n) { printf("%s resumed\n", (char *)name); }
static const struct ext_idle_notification_v1_listener notification = {idled, resumed};

static void global(void *d, struct wl_registry *r, uint32_t id, const char *iface, uint32_t v) {
    if (!strcmp(iface, wl_seat_interface.name))
        seat = wl_registry_bind(r, id, &wl_seat_interface, 1);
    if (!strcmp(iface, ext_idle_notifier_v1_interface.name))
        notifier = wl_registry_bind(r, id, &ext_idle_notifier_v1_interface, 2);
}
static void global_remove(void *d, struct wl_registry *r, uint32_t id) {}
static const struct wl_registry_listener registry = {global, global_remove};

int main(void) {
    setvbuf(stdout, NULL, _IOLBF, 0);
    struct wl_display *display = wl_display_connect(NULL);
    wl_registry_add_listener(wl_display_get_registry(display), &registry, NULL);
    wl_display_roundtrip(display);
    ext_idle_notification_v1_add_listener(
        ext_idle_notifier_v1_get_idle_notification(notifier, 2000, seat), &notification, "normal");
    ext_idle_notification_v1_add_listener(
        ext_idle_notifier_v1_get_input_idle_notification(notifier, 2000, seat), &notification, "input-only");
    while (wl_display_dispatch(display) != -1)
        ;
}
