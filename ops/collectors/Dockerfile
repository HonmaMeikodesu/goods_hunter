FROM python:3.10-slim

COPY google-chrome-stable_current_amd64.deb mihomo-linux-amd64-v1.19.21.deb /tmp/
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends fonts-liberation xvfb \
        /tmp/google-chrome-stable_current_amd64.deb /tmp/mihomo-linux-amd64-v1.19.21.deb \
    && rm -rf /var/lib/apt/lists/* /tmp/*.deb

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY geoip.metadb /etc/mihomo/
COPY bypass_cloudflare.py search_page.py select_proxy.py yahoo_fleamarket.py xianyu.py page_server.py ./
COPY code/ ./code/
COPY entrypoint.sh /usr/local/bin/goods-hunter-collector
RUN chmod 755 /usr/local/bin/goods-hunter-collector

ENV PYTHONUNBUFFERED=1
EXPOSE 9000
ENTRYPOINT ["/usr/local/bin/goods-hunter-collector"]
CMD ["python", "/app/page_server.py"]
