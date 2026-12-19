#!/bin/bash
# No host network, writable mounts, inherited credentials, disks, KVM or tap devices.
set -euo pipefail
umask 077
case ${1-} in
  smoke) limit=90 ;;
  faults) limit=720 ;;
  soak) limit=91000 ;;
  *) echo 'usage: run.sh smoke|faults|soak' >&2; exit 2 ;;
esac
lab=$(cd "$(dirname "$0")" && pwd -P)
exec </dev/null
exec timeout -k 5s "${limit}s" nice -n 10 bwrap --unshare-all --as-pid-1 --die-with-parent --new-session --clearenv \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --symlink /usr/bin/ld.bfd /etc/alternatives/ld --ro-bind /etc/fonts /etc/fonts \
  --ro-bind /etc/ld.so.cache /etc/ld.so.cache --ro-bind /etc/crypto-policies /etc/crypto-policies \
  --ro-bind "$lab" /lab --proc /proc --dev /dev --size 100663296 --tmpfs /tmp --chdir /tmp \
  --setenv LANG C --setenv PATH /usr/bin --setenv HOME /tmp --setenv OPENSSL_CONF /dev/null \
  -- /bin/bash -euo pipefail -c '
    test "$$" = 1
    ulimit -c 0
    ulimit -n 128
    ulimit -f 32768
    version=$(ls -1 /usr/lib/modules | sort -V | tail -1)
    tree=/usr/lib/modules/$version
    ln -s "$tree/vmlinuz" linux
    mkdir -p image/lib64 image/dev
    cp -L /lib64/{ld-linux-x86-64.so.2,libc.so.6} image/lib64
    xz -dc "$tree/kernel/drivers/net/ethernet/intel/e1000/e1000.ko.xz" >image/e1000.ko
    cc -std=c17 -Wall -Wextra -Werror -O2 -o image/init /lab/guest.c
    (cd image && find . -print0 | cpio --quiet -0 -o -H newc) >initrd
    printf "lab kernel=%s " "$version"
    qemu-system-x86_64 --version | head -1
    exec python3 -Bsu /lab/lab.py "$1"
  ' offline "$1"
