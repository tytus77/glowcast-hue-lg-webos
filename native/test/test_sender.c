/* Fake capture source: mimics hyperion-webos / hyperion_client.c exactly.
 * Connects to huestream's capture server on 127.0.0.1:PORT, sends a Register
 * with priority 150 (as PicCap does), and — like the real client — sends NO
 * image frames until it has read a Reply whose `registered` equals its own
 * priority. Then it sends RawImage frames (left half red, right half blue).
 * This mirrors hyperion_client.c's registration state machine so the test
 * actually catches a broken registration reply. Test-only. */
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <unistd.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <sys/time.h>
#include "flatcc/flatcc_builder.h"
#include "hyperion_request_builder.h"
#include "hyperion_reply_reader.h"

#define PRIORITY 150

static int send_msg(int fd, const void* buf, size_t sz) {
    unsigned char h[4] = {(sz>>24)&0xFF,(sz>>16)&0xFF,(sz>>8)&0xFF,sz&0xFF};
    if (write(fd, h, 4) != 4) return -1;
    if (write(fd, buf, sz) != (ssize_t)sz) return -1;
    return 0;
}

static int read_exact(int fd, void* buf, size_t n) {
    uint8_t* p = buf; size_t got = 0;
    while (got < n) {
        ssize_t r = read(fd, p + got, n - got);
        if (r <= 0) return -1;
        got += (size_t)r;
    }
    return 0;
}

/* read one length-prefixed Reply; return registered value, or -2 on error */
static int read_reply_registered(int fd) {
    uint8_t lh[4];
    if (read_exact(fd, lh, 4) != 0) return -2;
    uint32_t sz = (lh[0]<<24)|(lh[1]<<16)|(lh[2]<<8)|lh[3];
    if (sz == 0 || sz > 65536) return -2;
    uint8_t* b = malloc(sz);
    if (!b || read_exact(fd, b, sz) != 0) { free(b); return -2; }
    hyperionnet_Reply_table_t rep = hyperionnet_Reply_as_root(b);
    int video = rep ? hyperionnet_Reply_video(rep) : -1;
    int reg = rep ? hyperionnet_Reply_registered(rep) : -1;
    free(b);
    /* mimic hyperion_client.c: a video reply (video != -1) is not a registration */
    if (video != -1) return -1;
    return reg;
}

static int send_register(int fd, flatcc_builder_t* B) {
    flatcc_builder_reset(B);
    hyperionnet_Request_create_as_root(B,
        hyperionnet_Command_as_Register(
            hyperionnet_Register_create(B, flatcc_builder_create_string_str(B,"test"), PRIORITY)));
    size_t sz; void* buf = flatcc_builder_finalize_buffer(B,&sz);
    int r = send_msg(fd, buf, sz); free(buf);
    return r;
}

int main(int argc, char** argv) {
    int port = (argc > 1) ? atoi(argv[1]) : 19400;
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in a; memset(&a,0,sizeof(a));
    a.sin_family = AF_INET; a.sin_port = htons(port);
    inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
    for (int tries = 0; connect(fd,(struct sockaddr*)&a,sizeof(a)) < 0; tries++) {
        if (tries > 50) { perror("connect"); return 1; }
        usleep(100000);
    }
    flatcc_builder_t B; flatcc_builder_init(&B);

    /* registration state machine, like hyperion_client.c */
    if (send_register(fd, &B) != 0) { fprintf(stderr,"sender: register send failed\n"); return 1; }
    int registered = 0;
    for (int tries = 0; tries < 20 && !registered; tries++) {
        int reg = read_reply_registered(fd);
        if (reg == -2) { fprintf(stderr,"sender: no reply / closed before register\n"); return 1; }
        if (reg == PRIORITY) { registered = 1; break; }
        /* not yet registered — resend Register, as the real client does */
        if (send_register(fd, &B) != 0) break;
    }
    if (!registered) { fprintf(stderr,"sender: FAILED to register (bad Reply.registered)\n"); return 1; }
    printf("sender: registered (priority %d)\n", PRIORITY);

    /* frame: 4x2 RGB, left half red, right half blue */
    int w=4,h=2; unsigned char px[4*2*3]; memset(px,0,sizeof(px));
    for (int y=0;y<h;y++) for (int x=0;x<w;x++){ unsigned char* p=px+(y*w+x)*3;
        if (x<2){p[0]=255;} else {p[2]=255;} }
    for (int n=0;n<5;n++) {
        flatcc_builder_reset(&B);
        hyperionnet_Request_create_as_root(&B,
            hyperionnet_Command_as_Image(
                hyperionnet_Image_create(&B,
                    hyperionnet_ImageType_as_RawImage(
                        hyperionnet_RawImage_create(&B,
                            flatbuffers_uint8_vec_create(&B, px, sizeof(px)), w, h)), -1)));
        size_t sz; void* buf = flatcc_builder_finalize_buffer(&B,&sz);
        if (send_msg(fd, buf, sz) != 0) { free(buf); break; }
        free(buf);
        /* drain the per-image reply so the socket doesn't back up */
        read_reply_registered(fd);
        usleep(100000);
    }
    flatcc_builder_clear(&B);
    printf("sender: done (5 frames sent)\n");
    sleep(1);
    close(fd);
    return 0;
}
