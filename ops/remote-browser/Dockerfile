FROM python:3.10-slim

ARG DEBIAN_MIRROR=https://deb.debian.org
RUN sed -i "s|http://deb.debian.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::https::Timeout=30 update \
    && apt-get -o Acquire::https::Timeout=30 install -y --no-install-recommends \
        chromium fonts-noto-cjk xvfb xauth x11vnc novnc websockify \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 10001 browser \
    && install -d -m 700 -o browser -g browser /profile

COPY start.sh /usr/local/bin/goods-hunter-remote-browser
RUN chmod 755 /usr/local/bin/goods-hunter-remote-browser
ENV HOME=/home/browser TINI_KILL_PROCESS_GROUP=1
USER browser
VOLUME ["/profile"]
EXPOSE 6080
ENTRYPOINT ["xvfb-run", "-a", "-s", "-screen 0 1024x768x24 -nolisten tcp", "/usr/local/bin/goods-hunter-remote-browser"]
CMD ["about:blank"]
