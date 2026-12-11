# TDTU e-paper display

From this directory on the server, copy `.env.example` to `.env`. Set your portal credentials, a unique admin token, and a device token. Build and start the service with `docker compose up --build -d`, then check `http://127.0.0.1:8787/api/health` from the VM.

Point a reverse proxy on the VM at `127.0.0.1:8787` and give it an HTTPS hostname. To change the proxy’s upstream port, set `EINK_HOST_PORT` in `.env` and update the proxy. The container always listens on port 8787.

Copy `../firmware/src/config.example.h` to `../firmware/src/config.h`. Set your Wi-Fi details, panel pins, the proxy’s HTTPS hostname in `SERVER_BASE_URL`, and the CA certificate that verifies it in `SERVER_ROOT_CA`. Set `DEVICE_TOKEN` to the same value as in `.env`. Flash the first build over USB. Later firmware updates require certificate-verified HTTPS.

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
