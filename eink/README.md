# TDTU e-paper display

From this directory on the server, copy `.env.example` to `.env`. Set your portal credentials, a unique admin token, and a device token. Build and start the service with `docker compose up --build -d`, then check `http://127.0.0.1:8787/api/health` from the VM.

Point a reverse proxy on the VM at `127.0.0.1:8787` and give it an HTTPS hostname. To change the proxy’s upstream port, set `EINK_HOST_PORT` in `.env` and update the proxy. The container always listens on port 8787.

Copy `../firmware/src/config.example.h` to `../firmware/src/config.h`. Set your Wi-Fi details, panel pins, the proxy’s HTTPS hostname in `SERVER_BASE_URL`, and the CA certificate that verifies it in `SERVER_ROOT_CA`. Set `DEVICE_TOKEN` to the same value as in `.env`. Flash the first build over USB. Later firmware updates require certificate-verified HTTPS.

## On-device settings

On the same Wi-Fi network, open the ESP32 address printed as `[web] http://...` in the 115200 baud serial console after resetting the board. Sign in as `admin` with the generated password printed on the same line. Keep the settings page on your trusted LAN.

- **Agenda** and **Weekly calendar** use the approved 400 × 300 AI Studio layout with the actual schedule. **Server default** follows the existing auto, classes, exams, or note mode on the server.
- Agenda and Weekly prefer the English names supplied by the portal. The weekly grid uses short names like OOP for Object-Oriented Programming. If an English name is missing, the display uses the course code or the original name with accents removed.
- Set the refresh interval to **0** to follow the server's timing, or choose a fixed interval from 1 to 480 minutes. **Refresh now** checks for a new frame without saving form changes.
- The ESP32 stays on Wi-Fi by default. If you turn on **Deep sleep**, the settings page is unavailable while the device sleeps. Reset the board to get a 60-second settings window. Saved preferences survive a reset.

Update the server alongside the firmware. To inspect the one-bit screen from the server, open `/api/preview.png?view=agenda` or `/api/preview.png?view=weekly` with the configured device token.

For each update, build with a new `FW_VERSION`, copy the binary into the data volume under a versioned filename, and set `firmware.version` and `firmware.binPath` together in `config.json`. The device remembers the last image it installed, so it skips that image if its advertised version still disagrees after reboot.

Compose stores the schedule, config, and portal session in the `eink-data` named volume. If you have data from the old `./data` bind mount, stop the service and copy it into the volume before starting the new deployment:

```sh
docker compose stop
docker compose build
docker compose run --rm --no-deps --user root --volume "$PWD/data:/old-data:ro" --entrypoint sh tdtu-eink -c 'cp -a /old-data/. /data/ && chown -R node:node /data'
docker compose up -d
```

Use the running server’s sync endpoint for manual refreshes during deployment. The standalone `sync` command is intended for use with the service stopped.

Custom `scrape.loginSelectors` use browser CSS selectors. Use a button ID or attribute selector for custom submit controls.
