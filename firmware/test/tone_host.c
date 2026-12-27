// SPDX-License-Identifier: GPL-3.0-only
// The test tone's real source (firmware/tone/main/main.c), compiled for a PC
// against fake_idf and run: which RF test function does each command call,
// with what, and does an output always stop by itself?
#include "../tone/main/main.c"

static int checks;
#define CHECK(c) do { checks++; if (!(c)) { fprintf(stderr, "FAILED %s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } } while (0)

static const char *cmd(const char *text)
{
    static char line[96], reply[600];
    size_t before = fake_out_len;
    snprintf(line, sizeof line, "%s", text);
    if (!setjmp(fake_back)) handle_line(line);
    size_t n = fake_out_len - before; if (n >= sizeof reply) n = sizeof reply - 1;
    memcpy(reply, fake_out + before, n); reply[n] = 0;
    if (n && reply[n - 1] == '\n') reply[n - 1] = 0;
    printf("> %s\n< %s\n", text, reply);
    return reply;
}
static void run_ms(int ms) { fake_stop_us = fake_us + (int64_t)ms * 1000; if (!setjmp(fake_back)) watch_task(NULL); fake_stop_us = 0; }
static bool starts_with(const char *s, const char *prefix) { return !strncmp(s, prefix, strlen(prefix)); }
static fake_event_t *last(const char *what) { for (int i = fake_n_events - 1; i >= 0; i--) if (!strcmp(fake_events[i].what, what)) return &fake_events[i]; return NULL; }

int main(void)
{
    memset(fake_flash, 0xff, sizeof fake_flash);
    // ---- power-up: the board says what it is and answers before the radio has been set up ----
    app_main();
    CHECK(starts_with(fake_out, "XWTONE 2 ") && strstr(fake_out, "settings=defaults\n"));
    CHECK(fake_n_events == 0 && rf == RF_STARTING);
    CHECK(starts_with(cmd("INFO"), "XWTONE 2 ")); CHECK(strstr(cmd("STATUS?"), "\"rf\":\"starting\",\"rf_ms\":-1,\"output\":\"off\""));
    CHECK(starts_with(cmd("TONE MHZ 2440 80"), "ERR TONE: the radio is still starting")); CHECK(fake_n_events == 0);
    // the RF test library is then set up in the documented order, and still nothing is on the air
    fake_us += 730000; rf_task(NULL);
    CHECK(fake_n_events == 3 && !strcmp(fake_events[0].what, "rf_power_on") && !strcmp(fake_events[1].what, "rf_config") && fake_events[1].channel == 1 && !strcmp(fake_events[2].what, "rf_init"));
    CHECK(strstr(cmd("STATUS?"), "\"rf\":\"ready\",\"rf_ms\":730,"));
    run_ms(5000);
    CHECK(fake_n_events == 3 && output == OUT_OFF);
    CHECK(!strcmp(cmd("SYNC 42"), "SYNC 42")); CHECK(starts_with(cmd("INFO"), "XWTONE 2 ")); cmd("CAPS"); cmd("VERSION?");
    CHECK(strstr(cmd("STATUS?"), "\"output\":\"off\""));

    // ---- a Wi-Fi-grid carrier: channel 6 is 2437 MHz, attenuation in quarter dB, stops itself after 60 s ----
    CHECK(!strcmp(cmd("TONE WIFI 6 40"), "OK TONE 2437 MHz, stops in 60 s"));
    CHECK(last("rf_wifi_tone_on")->channel == 6 && last("rf_wifi_tone_on")->data[0] == 40 && last("rf_wifi_tone_on")->data[1] == 1);
    CHECK(strstr(cmd("STATUS?"), "\"output\":\"tone-wifi\",\"channel\":6,\"mhz\":2437,\"atten_qdb\":40,\"rate\":\"\",\"hold_s\":60,\"left_s\":60,\"repeat_s\":0"));
    run_ms(59000); CHECK(output == OUT_TONE_WIFI && !last("rf_wifi_tone_off"));
    run_ms(1500);  CHECK(output == OUT_OFF && last("rf_wifi_tone_off")->channel == 6 && auto_stops == 1);
    CHECK(!strcmp(cmd("TONE WIFI 14"), "OK TONE 2484 MHz, stops in 60 s")); CHECK(!strcmp(cmd("TONE WIFI 1"), "OK TONE 2412 MHz, stops in 60 s"));

    // ---- a BLE-grid carrier, by channel and by frequency; starting one output stops the other first ----
    fake_reset_journal();
    CHECK(!strcmp(cmd("TONE BLE 19 8"), "OK TONE 2440 MHz, stops in 60 s"));
    CHECK(!strcmp(fake_events[0].what, "rf_wifi_tone_off") && !strcmp(fake_events[1].what, "rf_ble_tone_on") && fake_events[1].channel == 19 && fake_events[1].data[0] == 8);
    CHECK(!strcmp(cmd("TONE MHZ 2450"), "OK TONE 2450 MHz, stops in 60 s")); CHECK(last("rf_ble_tone_on")->channel == 24);
    CHECK(!strcmp(cmd("TONE MHZ 2402"), "OK TONE 2402 MHz, stops in 60 s")); CHECK(!strcmp(cmd("TONE MHZ 2480"), "OK TONE 2480 MHz, stops in 60 s"));
    CHECK(!strcmp(cmd("OFF"), "OK OFF")); CHECK(last("rf_ble_tone_off")->channel == 39 && output == OUT_OFF);
    CHECK(!strcmp(cmd("OFF"), "OK OFF"));                         // off when already off is not an error and calls nothing
    CHECK(fake_count("rf_ble_tone_off") == fake_count("rf_ble_tone_on"));

    // ---- a shorter hold; changing it while on restarts the count ----
    CHECK(!strcmp(cmd("HOLD 5"), "OK HOLD 5"));
    CHECK(!strcmp(cmd("TONE BLE 0"), "OK TONE 2402 MHz, stops in 5 s"));
    run_ms(4000); CHECK(output == OUT_TONE_BLE);
    CHECK(strstr(cmd("STATUS?"), "\"left_s\":"));
    CHECK(!strcmp(cmd("HOLD 10"), "OK HOLD 10")); run_ms(8000); CHECK(output == OUT_TONE_BLE);
    run_ms(3000); CHECK(output == OUT_OFF && auto_stops == 2);
    CHECK(starts_with(cmd("HOLD 0"), "ERR")); CHECK(starts_with(cmd("HOLD 601"), "ERR")); CHECK(starts_with(cmd("HOLD x"), "ERR"));

    // ---- Wi-Fi test packets: the task the command creates makes the calls; they stop with the test-stop call ----
    fake_reset_journal(); fake_last_task = NULL;
    CHECK(!strcmp(cmd("PKT WIFI 11 54 20 200 500"), "OK PKT 2462 MHz, stops in 10 s"));
    CHECK(fake_last_task == wifi_pkt_task); fake_last_task(NULL);
    CHECK(last("rf_test_start")->channel == 3);
    { const fake_event_t *e = last("rf_wifi_pkt"); CHECK(e->channel == 11 && e->data[0] == PHY_RATE_54M && e->data[1] == 20 && e->data[2] == 200 && e->data[4] == (500 & 255) && e->data[6] == 0); }
    CHECK(strstr(cmd("STATUS?"), "\"output\":\"pkt-wifi\",\"channel\":11,\"mhz\":2462,\"atten_qdb\":20,\"rate\":\"54\""));
    run_ms(11000); CHECK(output == OUT_OFF && last("rf_test_stop"));
    CHECK(starts_with(cmd("PKT WIFI 6 MCS7"), "OK PKT 2437")); fake_last_task(NULL);
    { const fake_event_t *e = last("rf_wifi_pkt"); CHECK(e->data[0] == PHY_RATE_MCS7 && e->data[1] == 0 && e->data[2] == 100 && (e->data[4] | (e->data[5] << 8)) == 1000); }
    CHECK(starts_with(cmd("PKT WIFI 1 5.5"), "OK PKT 2412")); fake_last_task(NULL); CHECK(last("rf_wifi_pkt")->data[0] == PHY_RATE_5M5);
    // BLE test packets
    CHECK(starts_with(cmd("PKT BLE 37"), "OK PKT 2476")); CHECK(fake_last_task == ble_pkt_task); fake_last_task(NULL);
    { const fake_event_t *e = last("rf_ble_pkt"); CHECK(e->channel == 37 && e->data[0] == 8 && e->data[1] == 37 && e->data[2] == PHY_BLE_TYPE_prbs9 && e->data[4] == 0); }
    cmd("OFF");

    // ---- what is refused: nothing reaches the radio ----
    fake_reset_journal();
    static const char *bad[] = { "TONE", "TONE WIFI", "TONE WIFI 0", "TONE WIFI 15", "TONE WIFI 36", "TONE BLE 40", "TONE MHZ 2401", "TONE MHZ 2400", "TONE MHZ 2482", "TONE MHZ 5180",
        "TONE WIFI 6 161", "TONE WIFI 6 -4", "TONE WIFI six", "TONE WIFI 6 0 0", "TONE ZIGBEE 11", "PKT WIFI 6", "PKT WIFI 6 7", "PKT WIFI 6 54 0 10", "PKT WIFI 6 54 0 2000", "PKT WIFI 0 54",
        "PKT BLE 40", "PKT BLE 3 4", "PKT MHZ 2440", "FROB" };
    for (unsigned i = 0; i < sizeof bad / sizeof bad[0]; i++) CHECK(starts_with(cmd(bad[i]), "ERR"));
    CHECK(fake_n_events == 0 && output == OUT_OFF);

    // ---- running from a power supply alone: AUTOSTART, REPEAT, SAVE, and what the next power-up does ----
    CHECK(starts_with(cmd("AUTOSTART ON"), "OK"));                // an output has been started before: that is what will be repeated
    CHECK(!strcmp(cmd("HOLD 20"), "OK HOLD 20")); CHECK(!strcmp(cmd("REPEAT 10"), "OK REPEAT 10"));
    CHECK(starts_with(cmd("REPEAT 3601"), "ERR")); CHECK(starts_with(cmd("AUTOSTART MAYBE"), "ERR"));
    CHECK(!strcmp(cmd("TONE MHZ 2450 80"), "OK TONE 2450 MHz, stops in 20 s, then repeats"));
    CHECK(!strcmp(cmd("SAVE"), "OK SAVE starts at power-up"));
    printf("# cfg autostart tone 2450 MHz 20 dB hold 20 repeat 10: "); for (int i = 0; i < CFG_LEN; i++) printf("%02x", fake_flash[i]); printf("\n");
    // on for 20 s, off for 10 s, on again, by itself
    fake_reset_journal();
    run_ms(20500); CHECK(output == OUT_OFF && fake_count("rf_ble_tone_off") == 1 && strstr(cmd("STATUS?"), "\"back_in_s\":10"));
    run_ms(9000);  CHECK(output == OUT_OFF);
    run_ms(1500);  CHECK(output == OUT_TONE_BLE && fake_count("rf_ble_tone_on") == 1 && last("rf_ble_tone_on")->channel == 24 && last("rf_ble_tone_on")->data[0] == 80);
    run_ms(31000); CHECK(fake_count("rf_ble_tone_on") == 2 && fake_count("rf_ble_tone_off") == 2);
    // OFF also cancels the repeat that was waiting
    run_ms(15000); cmd("OFF"); { int on = fake_count("rf_ble_tone_on"); run_ms(60000); CHECK(output == OUT_OFF && fake_count("rf_ble_tone_on") == on); }
    // power is removed and applied again: RAM is gone, flash is not
    {
        output = OUT_OFF; now = saved = (what_t){ 0 }; autostart = false; hold_s = 60; repeat_s = 0; rf = RF_STARTING; again_at_us = 0; settings_from = "defaults";
        fake_out_len = 0; fake_reset_journal(); fake_us = 0;
        app_main();
        CHECK(strstr(fake_out, "settings=stored autostart\n") && fake_n_events == 0);
        fake_us += 500000; rf_task(NULL);
        CHECK(output == OUT_TONE_BLE && last("rf_ble_tone_on")->channel == 24 && hold_s == 20 && repeat_s == 10);   // nobody typed anything
        CHECK(strstr(cmd("STATUS?"), "\"autostart\":true,\"saved\":{\"output\":\"tone-ble\",\"mhz\":2450,\"atten_qdb\":80,\"rate\":\"\"},\"settings\":\"stored\""));
        run_ms(31000); CHECK(fake_count("rf_ble_tone_on") == 2);
    }
    // packets can be what power-up starts too; a board told AUTOSTART OFF stays silent but keeps what it would send
    CHECK(starts_with(cmd("PKT WIFI 6 54 40 200 500"), "OK PKT 2437")); CHECK(starts_with(cmd("REPEAT 0"), "OK")); CHECK(starts_with(cmd("HOLD 60"), "OK")); CHECK(starts_with(cmd("SAVE"), "OK SAVE starts"));
    printf("# cfg autostart packets ch 6 rate 54 10 dB 200 bytes gap 500 hold 60 repeat 0: "); for (int i = 0; i < CFG_LEN; i++) printf("%02x", fake_flash[i]); printf("\n");
    CHECK(starts_with(cmd("AUTOSTART OFF"), "OK")); CHECK(!strcmp(cmd("SAVE"), "OK SAVE stays off at power-up"));
    printf("# cfg silent, same packets saved: "); for (int i = 0; i < CFG_LEN; i++) printf("%02x", fake_flash[i]); printf("\n");
    // damaged or foreign settings are ignored whole
    {
        uint8_t good[CFG_LEN]; memcpy(good, fake_flash, CFG_LEN);
        const unsigned before = hold_s;
        uint8_t bad[CFG_LEN]; memcpy(bad, good, CFG_LEN); bad[10] ^= 1; CHECK(!cfg_decode(bad) && hold_s == before);          // CRC
        memcpy(bad, good, CFG_LEN); bad[6] = 99; { uint32_t c = crc32_of(bad, 20); bad[20] = (uint8_t)c; bad[21] = (uint8_t)(c >> 8); bad[22] = (uint8_t)(c >> 16); bad[23] = (uint8_t)(c >> 24); } CHECK(!cfg_decode(bad));   // a channel that does not exist, CRC correct
        memset(bad, 0xff, CFG_LEN); CHECK(!cfg_decode(bad)); CHECK(cfg_decode(good));
    }
    CHECK(!strcmp(cmd("DEFAULTS"), "OK DEFAULTS")); CHECK(!autostart && saved.kind == OUT_OFF && hold_s == 60 && output == OUT_OFF);
    CHECK(starts_with(cmd("AUTOSTART ON"), "ERR AUTOSTART start an output first"));
    printf("# cfg defaults: "); for (int i = 0; i < CFG_LEN; i++) printf("%02x", fake_flash[i]); printf("\n");

    // ---- RESET stops the output before restarting ----
    cmd("TONE BLE 5");
    static char reset[] = "RESET";
    const int how = setjmp(fake_back);
    if (!how) handle_line(reset);
    CHECK(how == 3 && last("rf_ble_tone_off") && output == OUT_OFF);

    printf("tone host test ok: %d checks\n", checks);
    return 0;
}
