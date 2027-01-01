/*
 * huestream — native data-plane for GlowCast for Hue (webOS 5 / ARM).
 *
 * Receives captured frames from webosbrew `hyperion-webos` (PicCap) over the
 * Hyperion flatbuffers protocol on TCP 127.0.0.1:19400, averages configured
 * screen regions into per-channel RGB, smooths, and streams them to a Philips
 * Hue Bridge v2 over the Entertainment API v2 (DTLS-PSK, AES-128-GCM, UDP :2100,
 * "HueStream" v2.0).
 *
 * v0.2: writes a status file (for the on-screen UI), keeps the stream alive with
 * an idle "armed" color when no frames arrive, and supports TEST mode (TEST=1)
 * which ignores capture and streams a slow color cycle — to tell apart a DTLS/
 * bridge problem from a capture problem without needing SSH.
 *
 * Config file (key=value then channel lines):
 *   HOST / IDENTITY / PSKHEX / CONFIGID / FPS / ALPHA / STEP / CHANNELS
 *   TEST=0|1          STATUSFILE=/path/to/status.json
 *   BRIGHT=0..1       initial brightness factor
 *   CTLFILE=/path     live control file holding "<bright> <alpha>" (polled)
 *   <id> <x0> <y0> <x1> <y1>      (one line per channel; coords 0..1)
 *
 * v0.5: brightness factor + live responsiveness (alpha), both read from CTLFILE
 * while streaming so the on-screen sliders apply instantly without a restart.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <unistd.h>
#include <errno.h>
#include <signal.h>
#include <time.h>
#include <math.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/select.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <netinet/in.h>

#include "mbedtls/net_sockets.h"
#include "mbedtls/ssl.h"
#include "mbedtls/entropy.h"
#include "mbedtls/ctr_drbg.h"
#include "mbedtls/timing.h"
#include "mbedtls/ssl_ciphersuites.h"

#include "hyperion_request_reader.h"
#include "hyperion_reply_builder.h"

#define CAP_PORT 19400
#define HUE_PORT "2100"
#define MAX_CHANNELS 60
#define HDR_LEN 52
#define PER_CH 7

static volatile int g_run = 1;
static void on_sig(int s) { (void)s; g_run = 0; }

typedef struct { int id; float x0, y0, x1, y1; } region_t;

typedef struct {
    char host[64];
    char identity[128];
    unsigned char psk[64];
    size_t psk_len;
    char config_id[40];
    int fps;
    float alpha;
    int step;
    int test;
    int port;
    char statusfile[256];
    char ctlfile[256];      /* polled live: "<bright> <alpha>" (0..1 each) */
    float bright;           /* brightness factor 0..1 (live) */
    int nch;
    region_t ch[MAX_CHANNELS];
} config_t;

static long now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000L + t.tv_nsec / 1000000L;
}

static int hexdecode(const char* hex, unsigned char* out, size_t out_max, size_t* out_len) {
    size_t n = strlen(hex);
    if (n % 2 != 0 || n / 2 > out_max) return -1;
    for (size_t i = 0; i < n / 2; i++) {
        unsigned v;
        if (sscanf(hex + 2 * i, "%2x", &v) != 1) return -1;
        out[i] = (unsigned char)v;
    }
    *out_len = n / 2;
    return 0;
}

static int load_config(const char* path, config_t* c) {
    FILE* f = fopen(path, "r");
    if (!f) { fprintf(stderr, "cannot open config %s\n", path); return -1; }
    memset(c, 0, sizeof(*c));
    c->fps = 50; c->alpha = 0.3f; c->step = 2; c->test = 0; c->port = CAP_PORT; c->bright = 1.0f;
    char line[512], pskhex[160] = {0};
    int ch_read = 0;
    while (fgets(line, sizeof(line), f)) {
        if (line[0] == '#' || line[0] == '\n') continue;
        if (!strncmp(line, "HOST=", 5)) sscanf(line + 5, "%63s", c->host);
        else if (!strncmp(line, "IDENTITY=", 9)) sscanf(line + 9, "%127s", c->identity);
        else if (!strncmp(line, "PSKHEX=", 7)) sscanf(line + 7, "%159s", pskhex);
        else if (!strncmp(line, "CONFIGID=", 9)) sscanf(line + 9, "%39s", c->config_id);
        else if (!strncmp(line, "FPS=", 4)) c->fps = atoi(line + 4);
        else if (!strncmp(line, "ALPHA=", 6)) c->alpha = (float)atof(line + 6);
        else if (!strncmp(line, "STEP=", 5)) c->step = atoi(line + 5);
        else if (!strncmp(line, "TEST=", 5)) c->test = atoi(line + 5);
        else if (!strncmp(line, "PORT=", 5)) c->port = atoi(line + 5);
        else if (!strncmp(line, "STATUSFILE=", 11)) sscanf(line + 11, "%255s", c->statusfile);
        else if (!strncmp(line, "CTLFILE=", 8)) sscanf(line + 8, "%255s", c->ctlfile);
        else if (!strncmp(line, "BRIGHT=", 7)) c->bright = (float)atof(line + 7);
        else if (!strncmp(line, "CHANNELS=", 9)) c->nch = atoi(line + 9);
        else {
            region_t r;
            if (sscanf(line, "%d %f %f %f %f", &r.id, &r.x0, &r.y0, &r.x1, &r.y1) == 5
                && ch_read < MAX_CHANNELS) c->ch[ch_read++] = r;
        }
    }
    fclose(f);
    if (ch_read != c->nch || c->nch <= 0) {
        fprintf(stderr, "config channel count mismatch (%d declared, %d read)\n", c->nch, ch_read);
        return -1;
    }
    if (strlen(c->config_id) != 36) { fprintf(stderr, "config id must be 36 chars\n"); return -1; }
    if (hexdecode(pskhex, c->psk, sizeof(c->psk), &c->psk_len) != 0) { fprintf(stderr, "bad PSKHEX\n"); return -1; }
    if (c->step < 1) c->step = 1;
    if (c->bright < 0.f) c->bright = 0.f; if (c->bright > 1.f) c->bright = 1.f;
    if (c->alpha <= 0.f) c->alpha = 0.01f; if (c->alpha > 1.f) c->alpha = 1.f;
    return 0;
}

/* Live control: a tiny file holding "<bright> <alpha>". Polled by mtime so the
 * brightness and responsiveness sliders apply while streaming. Missing/garbage
 * leaves the current values untouched. */
static void poll_control(config_t* c, long* last_mtime) {
    if (!c->ctlfile[0]) return;
    struct stat st;
    if (stat(c->ctlfile, &st) != 0) return;
    long m = (long)st.st_mtime;
    if (m == *last_mtime) return;
    *last_mtime = m;
    FILE* f = fopen(c->ctlfile, "r");
    if (!f) return;
    float b = c->bright, a = c->alpha;
    if (fscanf(f, "%f %f", &b, &a) >= 1) {
        if (b < 0.f) b = 0.f; if (b > 1.f) b = 1.f;
        if (a <= 0.f) a = 0.01f; if (a > 1.f) a = 1.f;
        c->bright = b; c->alpha = a;
    }
    fclose(f);
}

static void write_status(const config_t* c, const char* dtls, const char* cap,
                         long frames, const int last[3]) {
    if (!c->statusfile[0]) return;
    char tmp[300];
    snprintf(tmp, sizeof(tmp), "%s.tmp", c->statusfile);
    FILE* f = fopen(tmp, "w");
    if (!f) return;
    fprintf(f, "{\"dtls\":\"%s\",\"capture\":\"%s\",\"frames\":%ld,\"last\":[%d,%d,%d],\"mode\":\"%s\"}\n",
            dtls, cap, frames, last[0], last[1], last[2], c->test ? "test" : "run");
    fclose(f);
    rename(tmp, c->statusfile);
}

/* returns fd, or -1 (errno set; EADDRINUSE means the port is taken) */
static int serve_capture(int port) {
    int s = socket(AF_INET, SOCK_STREAM, 0);
    if (s < 0) return -1;
    int one = 1;
    setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    struct sockaddr_in a;
    memset(&a, 0, sizeof(a));
    a.sin_family = AF_INET;
    a.sin_port = htons(port);
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (bind(s, (struct sockaddr*)&a, sizeof(a)) < 0) { close(s); return -1; }
    if (listen(s, 1) < 0) { close(s); return -1; }
    return s;
}

static int read_exact(int fd, void* buf, size_t n) {
    uint8_t* p = buf;
    size_t done = 0;
    while (done < n) {
        ssize_t r = read(fd, p + done, n - done);
        if (r <= 0) return -1;
        done += (size_t)r;
    }
    return 0;
}

static int write_message(int fd, const void* buf, size_t size) {
    uint8_t hdr[4] = { (uint8_t)((size >> 24) & 0xFF), (uint8_t)((size >> 16) & 0xFF),
                       (uint8_t)((size >> 8) & 0xFF), (uint8_t)(size & 0xFF) };
    if (write(fd, hdr, 4) != 4) return -1;
    if (write(fd, buf, size) != (ssize_t)size) return -1;
    return 0;
}

/* hyperion-webos (hyperion_client.c) only marks itself registered when a Reply
 * carries registered == its own priority, and bails out of parsing the moment
 * video != -1. So a Register must be answered with registered=<that priority>
 * and video left at its default (-1); any other message gets a plain success
 * reply (both fields default -1). Passing registered < 0 means "leave unset". */
static int send_reply(int fd, int registered) {
    flatcc_builder_t B;
    flatcc_builder_init(&B);
    hyperionnet_Reply_start_as_root(&B);
    if (registered >= 0) hyperionnet_Reply_registered_add(&B, registered);
    hyperionnet_Reply_end_as_root(&B);
    size_t sz;
    void* buf = flatcc_builder_finalize_buffer(&B, &sz);
    int ret = write_message(fd, buf, sz);
    free(buf);
    flatcc_builder_clear(&B);
    return ret;
}

static void average_region(const uint8_t* d, int w, int h, int ch,
                           const region_t* r, int step, int out[3]) {
    int px0 = (int)(r->x0 * w), px1 = (int)(r->x1 * w);
    int py0 = (int)(r->y0 * h), py1 = (int)(r->y1 * h);
    if (px0 < 0) px0 = 0; if (px1 > w) px1 = w;
    if (py0 < 0) py0 = 0; if (py1 > h) py1 = h;
    long rs = 0, gs = 0, bs = 0, n = 0;
    for (int y = py0; y < py1; y += step)
        for (int x = px0; x < px1; x += step) {
            const uint8_t* p = d + (size_t)(y * w + x) * ch;
            rs += p[0]; gs += p[1]; bs += p[2]; n++;
        }
    if (n == 0) { out[0] = out[1] = out[2] = 0; return; }
    out[0] = (int)(rs / n); out[1] = (int)(gs / n); out[2] = (int)(bs / n);
}

static inline uint16_t to16(int v) {
    if (v < 0) v = 0; if (v > 255) v = 255;
    return (uint16_t)((v << 8) | v);
}

static void hsv_rgb(float hdeg, int out[3]) {
    float s = 1.f, v = 1.f, h = fmodf(hdeg, 360.f) / 60.f;
    int i = (int)h;
    float f = h - i, p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    float r, g, b;
    switch (i) {
        case 0: r = v; g = t; b = p; break;
        case 1: r = q; g = v; b = p; break;
        case 2: r = p; g = v; b = t; break;
        case 3: r = p; g = q; b = v; break;
        case 4: r = t; g = p; b = v; break;
        default: r = v; g = p; b = q; break;
    }
    out[0] = (int)(r * 255); out[1] = (int)(g * 255); out[2] = (int)(b * 255);
}

int main(int argc, char** argv) {
    if (argc < 2) { fprintf(stderr, "usage: %s config.txt\n", argv[0]); return 2; }
    signal(SIGTERM, on_sig);
    signal(SIGINT, on_sig);
    signal(SIGPIPE, SIG_IGN);

    config_t cfg;
    if (load_config(argv[1], &cfg) != 0) return 1;
    int idle_color[3] = { 10, 0, 20 }; /* dim magenta = "armed, no capture yet" */
    write_status(&cfg, "connecting", "waiting", 0, idle_color);

    mbedtls_net_context net;
    mbedtls_ssl_context ssl;
    mbedtls_ssl_config conf;
    mbedtls_ctr_drbg_context drbg;
    mbedtls_entropy_context ent;
    mbedtls_timing_delay_context timer;
    mbedtls_net_init(&net); mbedtls_ssl_init(&ssl); mbedtls_ssl_config_init(&conf);
    mbedtls_ctr_drbg_init(&drbg); mbedtls_entropy_init(&ent);

    const char* pers = "hue-sync-gx";
    int ret;
    char errbuf[64];
    if ((ret = mbedtls_ctr_drbg_seed(&drbg, mbedtls_entropy_func, &ent,
                                     (const unsigned char*)pers, strlen(pers))) != 0) {
        fprintf(stderr, "drbg seed -0x%x\n", -ret); return 1;
    }
    if ((ret = mbedtls_net_connect(&net, cfg.host, HUE_PORT, MBEDTLS_NET_PROTO_UDP)) != 0) {
        snprintf(errbuf, sizeof(errbuf), "udp_connect:-0x%x", -ret);
        write_status(&cfg, errbuf, "waiting", 0, idle_color);
        fprintf(stderr, "%s\n", errbuf); return 1;
    }
    mbedtls_ssl_config_defaults(&conf, MBEDTLS_SSL_IS_CLIENT,
        MBEDTLS_SSL_TRANSPORT_DATAGRAM, MBEDTLS_SSL_PRESET_DEFAULT);
    mbedtls_ssl_conf_authmode(&conf, MBEDTLS_SSL_VERIFY_NONE);
    mbedtls_ssl_conf_rng(&conf, mbedtls_ctr_drbg_random, &drbg);
    static const int ciphers[] = { MBEDTLS_TLS_PSK_WITH_AES_128_GCM_SHA256, 0 };
    mbedtls_ssl_conf_ciphersuites(&conf, ciphers);
    mbedtls_ssl_conf_min_version(&conf, MBEDTLS_SSL_MAJOR_VERSION_3, MBEDTLS_SSL_MINOR_VERSION_3);
    mbedtls_ssl_conf_max_version(&conf, MBEDTLS_SSL_MAJOR_VERSION_3, MBEDTLS_SSL_MINOR_VERSION_3);
    mbedtls_ssl_conf_psk(&conf, cfg.psk, cfg.psk_len,
                         (const unsigned char*)cfg.identity, strlen(cfg.identity));
    mbedtls_ssl_setup(&ssl, &conf);
    mbedtls_ssl_set_bio(&ssl, &net, mbedtls_net_send, mbedtls_net_recv, mbedtls_net_recv_timeout);
    mbedtls_ssl_set_timer_cb(&ssl, &timer, mbedtls_timing_set_delay, mbedtls_timing_get_delay);

    do { ret = mbedtls_ssl_handshake(&ssl); }
    while (g_run && (ret == MBEDTLS_ERR_SSL_WANT_READ || ret == MBEDTLS_ERR_SSL_WANT_WRITE));
    if (ret != 0) {
        snprintf(errbuf, sizeof(errbuf), "handshake:-0x%x", -ret);
        write_status(&cfg, errbuf, "waiting", 0, idle_color);
        fprintf(stderr, "DTLS %s\n", errbuf); return 1;
    }
    fprintf(stderr, "[huestream] DTLS connected to %s, %d channels, test=%d\n",
            cfg.host, cfg.nch, cfg.test);
    write_status(&cfg, "connected", "waiting", 0, idle_color);

    /* packet scaffold */
    uint8_t pkt[HDR_LEN + MAX_CHANNELS * PER_CH];
    memcpy(pkt, "HueStream", 9);
    pkt[9] = 0x02; pkt[10] = 0x00; pkt[14] = 0x00;
    memcpy(pkt + 16, cfg.config_id, 36);

    float sm[MAX_CHANNELS][3];
    int tgt[MAX_CHANNELS][3];
    for (int i = 0; i < cfg.nch; i++) {
        sm[i][0] = idle_color[0]; sm[i][1] = idle_color[1]; sm[i][2] = idle_color[2];
        tgt[i][0] = idle_color[0]; tgt[i][1] = idle_color[1]; tgt[i][2] = idle_color[2];
    }

    int srv = -1, cli = -1;
    long last_bind_try = 0, last_ctl_mtime = 0, last_ctl_poll = 0;

    uint8_t* fb = NULL; size_t fbcap = 0;
    long frames = 0, last_send = 0, last_status = 0, last_frame_ms = 0;
    int send_ms = 1000 / (cfg.fps > 0 ? cfg.fps : 50);
    float hue = 0.f;
    const char* capstate = "waiting";

    while (g_run) {
        long t = now_ms();

        /* live brightness / responsiveness (poll ~4x/s, cheap) */
        if (t - last_ctl_poll > 250) { last_ctl_poll = t; poll_control(&cfg, &last_ctl_mtime); }

        /* normal mode: (re)bind the capture port; surface a taken port clearly */
        if (!cfg.test && srv < 0 && t - last_bind_try > 1500) {
            last_bind_try = t;
            srv = serve_capture(cfg.port);
            if (srv < 0) {
                capstate = (errno == EADDRINUSE) ? "port_busy" : "bind_error";
                fprintf(stderr, "[huestream] bind :%d failed: %s\n", cfg.port, strerror(errno));
            } else {
                capstate = "waiting";
                fprintf(stderr, "[huestream] listening on :%d\n", cfg.port);
            }
        }

        if (cfg.test) {
            /* TEST: ignore capture, cycle a color across all channels */
            hue += 1.2f;
            int c[3]; hsv_rgb(hue, c);
            for (int i = 0; i < cfg.nch; i++) { tgt[i][0] = c[0]; tgt[i][1] = c[1]; tgt[i][2] = c[2]; }
            capstate = "test";
        } else if (srv < 0) {
            /* port not open yet (e.g. busy) — keep the stream alive at idle */
            usleep(send_ms * 1000);
        } else {
            /* wait for / read capture frames via select */
            fd_set rf; FD_ZERO(&rf);
            int mx = srv;
            if (cli < 0) FD_SET(srv, &rf); else { FD_SET(cli, &rf); if (cli > mx) mx = cli; }
            struct timeval tv = { 0, send_ms * 1000 };
            int sr = select(mx + 1, &rf, NULL, NULL, &tv);
            if (sr > 0) {
                if (cli < 0 && FD_ISSET(srv, &rf)) {
                    cli = accept(srv, NULL, NULL);
                    capstate = "connected";
                } else if (cli >= 0 && FD_ISSET(cli, &rf)) {
                    uint8_t lh[4];
                    if (read_exact(cli, lh, 4) != 0) { close(cli); cli = -1; capstate = "waiting"; }
                    else {
                        uint32_t msz = (lh[0] << 24) | (lh[1] << 16) | (lh[2] << 8) | lh[3];
                        if (msz == 0 || msz > 32u * 1024 * 1024) { close(cli); cli = -1; capstate = "waiting"; }
                        else {
                            if (msz > fbcap) { free(fb); fb = malloc(msz); fbcap = msz; }
                            if (!fb || read_exact(cli, fb, msz) != 0) { close(cli); cli = -1; capstate = "waiting"; }
                            else {
                                hyperionnet_Request_table_t req = hyperionnet_Request_as_root(fb);
                                int reg_reply = -1; /* -1 = plain success reply */
                                if (req) {
                                    int ct = hyperionnet_Request_command_type(req);
                                    if (ct == hyperionnet_Command_Register) {
                                        hyperionnet_Register_table_t rg =
                                            (hyperionnet_Register_table_t)hyperionnet_Request_command(req);
                                        /* echo the client's priority so it registers */
                                        reg_reply = rg ? hyperionnet_Register_priority(rg) : 0;
                                        if (reg_reply < 0) reg_reply = 0;
                                        fprintf(stderr, "[huestream] register, priority=%d\n", reg_reply);
                                    } else if (ct == hyperionnet_Command_Image) {
                                        hyperionnet_Image_table_t img =
                                            (hyperionnet_Image_table_t)hyperionnet_Request_command(req);
                                        if (img && hyperionnet_Image_data_type(img) == hyperionnet_ImageType_RawImage) {
                                            hyperionnet_RawImage_table_t raw =
                                                (hyperionnet_RawImage_table_t)hyperionnet_Image_data(img);
                                            flatbuffers_uint8_vec_t d = hyperionnet_RawImage_data(raw);
                                            int w = hyperionnet_RawImage_width(raw);
                                            int h = hyperionnet_RawImage_height(raw);
                                            size_t dl = flatbuffers_uint8_vec_len(d);
                                            if (w > 0 && h > 0 && dl >= (size_t)(w * h * 3)) {
                                                for (int i = 0; i < cfg.nch; i++)
                                                    average_region(d, w, h, 3, &cfg.ch[i], cfg.step, tgt[i]);
                                                frames++; last_frame_ms = t; capstate = "connected";
                                            }
                                        } else if (img && hyperionnet_Image_data_type(img) == hyperionnet_ImageType_NV12Image) {
                                            /* PicCap is in NV12 mode — we only decode RGB (RawImage).
                                             * Surface it so the user knows to turn NV12 OFF in PicCap. */
                                            capstate = "nv12_unsupported";
                                        }
                                    }
                                }
                                send_reply(cli, reg_reply);
                            }
                        }
                    }
                }
            }
            /* if capture connected but silent for >3s, fall back to idle */
            if (cli >= 0 && last_frame_ms && t - last_frame_ms > 3000) {
                for (int i = 0; i < cfg.nch; i++) {
                    tgt[i][0] = idle_color[0]; tgt[i][1] = idle_color[1]; tgt[i][2] = idle_color[2];
                }
                capstate = "connected-idle";
            }
        }

        /* send at the target rate (keepalive even without frames) */
        if (t - last_send >= send_ms) {
            int last[3] = {0,0,0};
            for (int i = 0; i < cfg.nch; i++) {
                sm[i][0] += (tgt[i][0] - sm[i][0]) * cfg.alpha;
                sm[i][1] += (tgt[i][1] - sm[i][1]) * cfg.alpha;
                sm[i][2] += (tgt[i][2] - sm[i][2]) * cfg.alpha;
                uint8_t* q = pkt + HDR_LEN + i * PER_CH;
                q[0] = (uint8_t)cfg.ch[i].id;
                float bf = cfg.bright;
                uint16_t R = to16((int)(sm[i][0] * bf + .5f)), G = to16((int)(sm[i][1] * bf + .5f)), Bv = to16((int)(sm[i][2] * bf + .5f));
                q[1] = R >> 8; q[2] = R & 0xFF; q[3] = G >> 8; q[4] = G & 0xFF; q[5] = Bv >> 8; q[6] = Bv & 0xFF;
                if (i == 0) { last[0] = (int)sm[i][0]; last[1] = (int)sm[i][1]; last[2] = (int)sm[i][2]; }
            }
            size_t plen = HDR_LEN + cfg.nch * PER_CH;
            int wr;
            do { wr = mbedtls_ssl_write(&ssl, pkt, plen); }
            while (wr == MBEDTLS_ERR_SSL_WANT_READ || wr == MBEDTLS_ERR_SSL_WANT_WRITE);
            if (wr < 0) {
                snprintf(errbuf, sizeof(errbuf), "write:-0x%x", -wr);
                write_status(&cfg, errbuf, capstate, frames, last);
                fprintf(stderr, "dtls %s\n", errbuf); break;
            }
            last_send = t;
            if (t - last_status >= 500) { write_status(&cfg, "connected", capstate, frames, last); last_status = t; }
        }
        if (cfg.test) usleep(send_ms * 1000);
    }

    fprintf(stderr, "[huestream] shutting down\n");
    mbedtls_ssl_close_notify(&ssl);
    free(fb);
    if (cli >= 0) close(cli);
    if (srv >= 0) close(srv);
    mbedtls_ssl_free(&ssl); mbedtls_ssl_config_free(&conf);
    mbedtls_ctr_drbg_free(&drbg); mbedtls_entropy_free(&ent); mbedtls_net_free(&net);
    return 0;
}
