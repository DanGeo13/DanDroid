/* Included in ggml.c by build-llama.sh for the Android server build. */
#include <pthread.h>
#include <stddef.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

#define DD_SAF_MODEL "dandroid-model.gguf"
#define DD_SAF_PROJECTOR "dandroid-projector.gguf"

static int dd_saf_fds[2] = {-1, -1};
static pthread_once_t dd_saf_once = PTHREAD_ONCE_INIT;

static void dd_saf_receive(void) {
    const char * name = getenv("DANDROID_MODEL_SOCKET");
    struct sockaddr_un address = { .sun_family = AF_UNIX };
    if (!name || strlen(name) >= sizeof(address.sun_path) - 1) {
        return;
    }
    size_t length = strlen(name);
    memcpy(address.sun_path + 1, name, length);
    int sock = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (sock < 0) {
        return;
    }
    if (connect(sock, (struct sockaddr *) &address, offsetof(struct sockaddr_un, sun_path) + 1 + length) == 0) {
        struct timeval limit = { .tv_sec = 10 };
        setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof(limit));
        char signal = 0;
        struct iovec data = { .iov_base = &signal, .iov_len = 1 };
        union { struct cmsghdr align; char bytes[CMSG_SPACE(sizeof(dd_saf_fds))]; } control;
        struct msghdr msg = {
            .msg_iov = &data,
            .msg_iovlen = 1,
            .msg_control = control.bytes,
            .msg_controllen = sizeof(control.bytes),
        };
        if (recvmsg(sock, &msg, MSG_CMSG_CLOEXEC) == 1 && !(msg.msg_flags & MSG_CTRUNC)) {
            struct cmsghdr * header = CMSG_FIRSTHDR(&msg);
            if (header && header->cmsg_level == SOL_SOCKET && header->cmsg_type == SCM_RIGHTS) {
                size_t count = header->cmsg_len >= CMSG_LEN(0) ? header->cmsg_len - CMSG_LEN(0) : 0;
                if (count == sizeof(int) || count == sizeof(dd_saf_fds)) {
                    memcpy(dd_saf_fds, CMSG_DATA(header), count);
                }
            }
        }
    }
    close(sock);
}

static FILE * dd_saf_open(int index) {
    pthread_once(&dd_saf_once, dd_saf_receive);
    if (dd_saf_fds[index] < 0) {
        errno = EACCES;
        return NULL;
    }
    int fd = dup(dd_saf_fds[index]);
    if (fd < 0) {
        return NULL;
    }
    FILE * file = NULL;
    if (lseek(fd, 0, SEEK_SET) == 0) {
        file = fdopen(fd, "rb");
    }
    if (!file) {
        close(fd);
    }
    return file;
}
