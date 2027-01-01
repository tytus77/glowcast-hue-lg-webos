/* Minimal DTLS-PSK (AES-128-GCM) server to validate huestream's stream.
 * Listens on UDP :2100, accepts one client, prints the first HueStream packet
 * it receives and checks the header + channel bytes. Test-only. */
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "mbedtls/net_sockets.h"
#include "mbedtls/ssl.h"
#include "mbedtls/entropy.h"
#include "mbedtls/ctr_drbg.h"
#include "mbedtls/timing.h"
#include "mbedtls/ssl_ciphersuites.h"

int main(void) {
    const unsigned char psk[16] = {0x01,0x23,0x45,0x67,0x89,0xab,0xcd,0xef,
                                   0x01,0x23,0x45,0x67,0x89,0xab,0xcd,0xef};
    const char* identity = "testid";
    mbedtls_net_context listen_fd, client_fd;
    mbedtls_ssl_context ssl; mbedtls_ssl_config conf;
    mbedtls_ctr_drbg_context drbg; mbedtls_entropy_context ent;
    mbedtls_timing_delay_context timer;
    int ret;
    mbedtls_net_init(&listen_fd); mbedtls_net_init(&client_fd);
    mbedtls_ssl_init(&ssl); mbedtls_ssl_config_init(&conf);
    mbedtls_ctr_drbg_init(&drbg); mbedtls_entropy_init(&ent);
    const char* pers = "srv";
    mbedtls_ctr_drbg_seed(&drbg, mbedtls_entropy_func, &ent, (const unsigned char*)pers, 3);
    if ((ret = mbedtls_net_bind(&listen_fd, "127.0.0.1", "2100", MBEDTLS_NET_PROTO_UDP)) != 0) {
        printf("bind -0x%x\n", -ret); return 1; }
    mbedtls_ssl_config_defaults(&conf, MBEDTLS_SSL_IS_SERVER,
        MBEDTLS_SSL_TRANSPORT_DATAGRAM, MBEDTLS_SSL_PRESET_DEFAULT);
    mbedtls_ssl_conf_authmode(&conf, MBEDTLS_SSL_VERIFY_NONE);
    mbedtls_ssl_conf_rng(&conf, mbedtls_ctr_drbg_random, &drbg);
    mbedtls_ssl_conf_dtls_cookies(&conf, NULL, NULL, NULL); /* disable for test */
    static const int cs[] = { MBEDTLS_TLS_PSK_WITH_AES_128_GCM_SHA256, 0 };
    mbedtls_ssl_conf_ciphersuites(&conf, cs);
    mbedtls_ssl_conf_psk(&conf, psk, sizeof(psk), (const unsigned char*)identity, strlen(identity));
    mbedtls_ssl_setup(&ssl, &conf);
    mbedtls_ssl_set_timer_cb(&ssl, &timer, mbedtls_timing_set_delay, mbedtls_timing_get_delay);
    printf("server: waiting on :2100\n"); fflush(stdout);
    if ((ret = mbedtls_net_accept(&listen_fd, &client_fd, NULL, 0, NULL)) != 0) {
        printf("accept -0x%x\n", -ret); return 1; }
    mbedtls_ssl_set_bio(&ssl, &client_fd, mbedtls_net_send, mbedtls_net_recv, mbedtls_net_recv_timeout);
    do { ret = mbedtls_ssl_handshake(&ssl); }
    while (ret == MBEDTLS_ERR_SSL_WANT_READ || ret == MBEDTLS_ERR_SSL_WANT_WRITE);
    if (ret != 0) { printf("handshake -0x%x\n", -ret); return 1; }
    printf("server: handshake OK, cipher=%s\n", mbedtls_ssl_get_ciphersuite(&ssl)); fflush(stdout);
    /* read up to N packets; print header once and the LAST packet's colors */
    unsigned char buf[2048];
    int n_read = 0, lastlen = 0;
    unsigned char last[2048];
    int limit = 150;
    int saw_hdr = 0;       /* at least one valid HueStream v2 packet */
    int saw_colors = 0;    /* at least one packet with ch0 red-dominant & ch1 blue-dominant */
    int max_ch0_r = 0;     /* peak ch0 red high-byte (for brightness checks) */
    for (int k = 0; k < limit; k++) {
        do { ret = mbedtls_ssl_read(&ssl, buf, sizeof(buf)); }
        while (ret == MBEDTLS_ERR_SSL_WANT_READ || ret == MBEDTLS_ERR_SSL_WANT_WRITE);
        if (ret <= 0) break;
        n_read++; lastlen = ret; memcpy(last, buf, ret);
        if (ret >= 52 && memcmp(buf, "HueStream", 9) == 0 && buf[9] == 2) {
            saw_hdr = 1;
            /* ch0 high byte R vs B; ch1 high byte R vs B */
            if (ret >= 52 + 2 * 7) {
                unsigned char* c0 = buf + 52;      /* id,R,R,G,G,B,B */
                unsigned char* c1 = buf + 52 + 7;
                int ch0_red  = c0[1] > c0[5] && c0[1] > 0x40;   /* R > B, bright */
                int ch1_blue = c1[5] > c1[1] && c1[5] > 0x40;   /* B > R, bright */
                if (ch0_red && ch1_blue) saw_colors = 1;
                if (ch0_red && c0[1] > max_ch0_r) max_ch0_r = c0[1];
            }
        }
    }
    if (n_read == 0) { printf("read nothing\n"); return 1; }
    printf("server: read %d packets; last %d bytes; header=%.9s ver=%d.%d configid=%.36s\n",
           n_read, lastlen, last, last[9], last[10], last + 16);
    for (int i = 52; i + 7 <= lastlen; i += 7)
        printf("  (last) ch%d R=%02x%02x G=%02x%02x B=%02x%02x\n", last[i],
               last[i+1], last[i+2], last[i+3], last[i+4], last[i+5], last[i+6]);
    printf("server: saw_valid_header=%d saw_capture_colors(ch0 red, ch1 blue)=%d max_ch0_R=0x%02x\n",
           saw_hdr, saw_colors, max_ch0_r);
    int ok = saw_hdr && saw_colors;
    printf(ok ? "RESULT: PASS\n" : "RESULT: FAIL\n");
    return ok ? 0 : 1;
}
