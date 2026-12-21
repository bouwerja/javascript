---
title: nginx and health checks
summary: A step-by-step setup of nginx in front of the API on a Linux server, with /health open to your monitoring and closed to everyone else.
files: src/health/index.js, ecosystem.config.cjs
---

## What you will set up

```text
browser or app  ──►  nginx (port 80 or 443)  ──►  API (port {{port}}, run by PM2)
your monitoring ──►  nginx /health (allowed addresses only)  ──►  API /health
```

nginx receives every request and passes it on to the API on the same server. It also decides who may call `/health`: the report is detailed (see [Health checks](health-checks#who-may-see-it)), so only this server, your private network and your monitoring may see it.

The commands are for Amazon Linux 2023, as used by the [deployment script](deployment). On Ubuntu or Debian, use `apt` instead of `dnf`; the nginx configuration is the same.

## Before you start

- The API is deployed and running under PM2 (see [Deployment](deployment)).
- On the server, this answers with `"healthy": true`:

```bash
curl -s http://127.0.0.1:{{port}}/health | jq '.healthy, .failed'
```

If it says `false`, fix what `failed` lists first; the `message` of each failed check says what is wrong.

## 1. Install nginx

```bash
sudo dnf install -y nginx
sudo systemctl enable --now nginx
```

`enable --now` starts nginx and makes it start again after every reboot.

## 2. Create the site configuration

Create one file for the API in `/etc/nginx/conf.d/`. Change the three marked lines to your own values:

```nginx /etc/nginx/conf.d/{{projectName}}.conf
upstream api {
    server 127.0.0.1:{{port}};          # CHANGE: the port in your env file (PORT)
    keepalive 16;
}

server {
    listen 80;
    server_name api.example.co.za;       # CHANGE: your API's domain name

    # The API refuses JSON bodies over 100 kB; stop them here already.
    client_max_body_size 100k;

    # The health check: only this server, your network and your monitoring.
    location = /health {
        allow 127.0.0.1;
        allow 10.0.0.0/16;               # CHANGE: your private network (VPC) range
        deny  all;

        proxy_pass http://api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_connect_timeout 2s;
        proxy_read_timeout 5s;           # the report takes at most about 3 s

        access_log off;                  # monitors call it every few seconds
    }

    # Everything else goes to the API.
    location / {
        proxy_pass http://api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

What the parts do:

| Part | Why |
|---|---|
| `upstream api` | Names the API's address once; `keepalive` reuses connections to it |
| `location = /health` | Matches exactly `/health`. `allow` and `deny` are read from top to bottom; the first match wins, and `deny all` refuses everyone else with `403` |
| `proxy_read_timeout 5s` | A health check that takes longer than 5 seconds is treated as a failure |
| `X-Forwarded-For` | Tells the API the caller's real IP address, which rate limiting needs (step 4) |
| `location /` | Everything that is not `/health` |

## 3. Check the configuration and load it

```bash
sudo nginx -t
sudo systemctl reload nginx
```

`nginx -t` checks the files for mistakes without changing anything. Only reload when it says `syntax is ok` and `test is successful`. `reload` applies the change without dropping open connections.

## 4. Tell the API it is behind a proxy

Behind nginx, every request seems to come from `127.0.0.1`, so all clients would share one rate limit. Add this to the production env file:

```env .env
TRUST_PROXY=1
```

Then restart the API so it reads the change:

```bash
pm2 reload {{projectName}}
```

## 5. Test it

```bash
# On the server, through nginx: the full report
curl -i http://127.0.0.1/health

# The API itself, through nginx: 401 means the API answered
curl -i http://127.0.0.1{{apiPrefix}}/users

# From your own computer, outside the allowed network: refused
curl -i http://api.example.co.za/health
```

| Test | Expected |
|---|---|
| `/health` from the server | `HTTP/1.1 200 OK` and `"healthy":true` (or `503` with the reasons) |
| `{{apiPrefix}}/users` without a token | `HTTP/1.1 401 Unauthorized` |
| `/health` from outside | `HTTP/1.1 403 Forbidden`, from nginx |

## 6. Have something call /health regularly

Free nginx (open source) does **not** call `/health` by itself. Choose at least one of these, depending on what sits in front of your servers.

### A cloud load balancer

An AWS Application Load Balancer, for example, can call `/health` on each server and stop sending traffic to a server that answers anything but `200`. In its target group's health check, set:

| Setting | Value |
|---|---|
| Path | `/health` |
| Success codes | `200` |
| Interval | 10 to 30 seconds |
| Unhealthy threshold | 2 or 3, so one slow moment does not take a server out |

The load balancer's requests come from inside your network, so the `allow` line for your network range (step 2) already lets them in.

### NGINX Plus

The paid version of nginx can call `/health` on each server itself, and skip servers whose report is not healthy:

```nginx /etc/nginx/conf.d/{{projectName}}.conf
match api_healthy {
    status 200;
    body ~ '"healthy":true';
}

upstream api {
    zone api 64k;                        # required for active checks
    server 10.0.1.10:{{port}};
    server 10.0.1.11:{{port}};
}

server {
    # ...as in step 2...
    location / {
        proxy_pass http://api;
        health_check uri=/health interval=10 fails=3 passes=2 match=api_healthy;
    }
}
```

`fails=3` takes a server out after three failed checks in a row; `passes=2` brings it back after two good ones.

### Monitoring and alerts

Whatever else you use, have someone told when the API is unhealthy: point your uptime monitoring at `/health` from an allowed address, or run a check on the server every minute:

```bash
# crontab -e on the server
* * * * * curl -fsS -o /dev/null --max-time 10 http://127.0.0.1/health || echo "{{projectName}} is unhealthy" | logger -t health
```

`curl -f` fails on any status other than `2xx`. Replace the `logger` part with your own alerting (email, Teams, a monitoring tool).

## 7. More than one API server behind one nginx

If one nginx sends traffic to two or more API servers, let it stop using a server that keeps failing:

```nginx /etc/nginx/conf.d/{{projectName}}.conf
upstream api {
    server 10.0.1.10:{{port}} max_fails=3 fail_timeout=30s;
    server 10.0.1.11:{{port}} max_fails=3 fail_timeout=30s;
    keepalive 16;
}

server {
    # ...as in step 2...
    location / {
        proxy_pass http://api;
        proxy_next_upstream error timeout http_502 http_503 http_504;
        proxy_next_upstream_tries 2;
        # ...the proxy_set_header lines from step 2...
    }
}
```

This is a **passive** check: nginx watches real requests rather than calling `/health`.

- A server that fails 3 times within 30 seconds is skipped for the next 30 seconds, then tried again.
- Connection errors and timeouts always count as failures. A `503` from the API counts only because `http_503` is listed in `proxy_next_upstream`.
- A failed `GET` is retried once on the other server. A `POST` that already reached a server is not retried, so nothing is created twice.
- With only one server in the `upstream`, nginx never marks it unavailable: there is nowhere else to send traffic.

## Troubleshooting

| You see | Likely cause | What to do |
|---|---|---|
| `502 Bad Gateway` | The API is not running, or the port in `upstream` is wrong | `pm2 status`, then `curl http://127.0.0.1:{{port}}/health` |
| `502`, and "Permission denied" in `/var/log/nginx/error.log` | SELinux stops nginx from connecting to the API | `sudo setsebool -P httpd_can_network_connect 1` |
| `504 Gateway Timeout` on `/health` | The report took more than 5 seconds | Call the API directly on the server to see which check is slow |
| `403 Forbidden` on `/health` from your monitoring | Its address is not in the `allow` lines | Add its address or range, then `nginx -t` and reload |
| `503` from `/health` | The API runs, but a check failed | Read `failed` and each failed check's `message` |
| Every client hits the rate limit at once | `TRUST_PROXY` is not set | Step 4 |
| `413 Request Entity Too Large` | A body over 100 kB | Expected; it matches the API's own limit |

After every change: `sudo nginx -t`, then `sudo systemctl reload nginx`.

## HTTPS

Add HTTPS with your organisation's certificate, or a free one from Let's Encrypt (the `certbot` tool can change the nginx file for you). Keep the `location = /health` block as it is: HTTPS changes how requests arrive, not who may see the report.
