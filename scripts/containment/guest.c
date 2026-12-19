// Synthetic init for a diskless, single-NIC VM. No shell, secrets, or shared filesystem.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <net/if.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/reboot.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <termios.h>
#include <unistd.h>

static void fail(const char *step) {
    perror(step);
    for (;;) pause();
}

static struct sockaddr_in address(const char *ip) {
    struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(9001)};
    if (inet_pton(AF_INET, ip, &a.sin_addr) != 1) fail("ip");
    return a;
}

static void link_up(const char *ip) {
    int driver = open("/e1000.ko", O_RDONLY);
    if (driver < 0 || syscall(SYS_finit_module, driver, "", 0) != 0) fail("guest nic");
    close(driver);
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    struct ifreq nic = {.ifr_name = "eth0"};
    struct sockaddr_in local = address(ip), mask = address("255.255.255.0");
    memcpy(&nic.ifr_addr, &local, sizeof(local));
    if (ioctl(fd, SIOCSIFADDR, &nic) < 0) fail("address");
    memcpy(&nic.ifr_netmask, &mask, sizeof(mask));
    if (ioctl(fd, SIOCSIFNETMASK, &nic) < 0) fail("mask");
    nic.ifr_flags = IFF_UP;
    if (ioctl(fd, SIOCSIFFLAGS, &nic) < 0) fail("link");
    close(fd);
}

static int channel(int listener) {
    if (listener >= 0) {
        int fd = accept(listener, NULL, NULL);
        if (fd < 0) fail("accept");
        return fd;
    }
    struct sockaddr_in dest = address("192.0.2.2");
    for (;;) {
        int fd = socket(AF_INET, SOCK_STREAM, 0);
        if (fd < 0) fail("socket");
        if (connect(fd, (struct sockaddr *)&dest, sizeof(dest)) == 0) return fd;
        close(fd);
        usleep(100000);
    }
}

static void exchange(int fd, int server) {
    char c = 'x';
    if (server && read(fd, &c, 1) != 1) fail("receive");
    if (write(fd, &c, 1) != 1) fail("send");
    if (!server && (read(fd, &c, 1) != 1 || c != 'x')) fail("echo");
}

int main(void) {
    const char *role = getenv("lab_side");
    if (getpid() != 1 || !role || (strcmp(role, "A") && strcmp(role, "B"))) return 2;
    struct termios tty;
    if (tcgetattr(0, &tty) != 0) fail("console");
    cfmakeraw(&tty);
    if (tcsetattr(0, TCSANOW, &tty) || fcntl(0, F_SETFL, O_NONBLOCK)) fail("tty");
    struct rlimit budget = {64 << 20, 64 << 20};
    if (setrlimit(RLIMIT_AS, &budget)) fail("memory limit");
    int server = role[0] == 'B', listener = -1;
    link_up(server ? "192.0.2.2" : "192.0.2.1");
    if (server) {
        listener = socket(AF_INET, SOCK_STREAM, 0);
        struct sockaddr_in local = address("192.0.2.2");
        if (bind(listener, (struct sockaddr *)&local, sizeof(local)) || listen(listener, 4)) fail("listen");
    }
    int stream = channel(listener);
    for (;;) {
        exchange(stream, server);
        int fresh = channel(listener);
        exchange(fresh, server);
        close(fresh);
        if (write(1, "tick\n", 5) != 5) fail("progress");
        char command;
        if (read(0, &command, 1) == 1) {
            if (command == 'P' && server) {
                // Confirm a request is actually in flight before the link is cut.
                char request;
                if (read(stream, &request, 1) != 1 || request != 'x') fail("pending request");
                if (write(1, "pending\n", 8) != 8) fail("pending notice");
                for (;;) pause();
            }
            if (command == 'M') {
                void *p = mmap(NULL, 128 << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
                if (p != MAP_FAILED || errno != ENOMEM) fail("quota ineffective");
                if (write(1, "quota\n", 6) != 6) fail("quota notice");
            }
            if (command == 'R') reboot(RB_AUTOBOOT); // Only PID 1 in the disposable guest.
        }
        usleep(200000);
    }
}
