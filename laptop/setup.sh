# Prepares Odgra's own Linux system. Runs once, as root, inside it. $1: the Ubuntu base archive.
set -eu
export DEBIAN_FRONTEND=noninteractive
BASE=$1
apt-get -qq update
apt-get -qq install -y --no-install-recommends btrfs-progs iproute2 iptables python3 ca-certificates kmod >/dev/null
truncate -s 64G /var/lib/odgra.btrfs
mkfs.btrfs -q -f /var/lib/odgra.btrfs
mkdir -p /w
mount -o loop,noatime,compress=lzo /var/lib/odgra.btrfs /w
btrfs subvolume create /w/base >/dev/null
tar -xzf "$BASE" -C /w/base
rm -f "$BASE"
mkdir -p /w/base/work /w/base/odgra
rm -f /w/base/etc/resolv.conf
cp -L /etc/resolv.conf /w/base/etc/resolv.conf
# A resolver on loopback (systemd-resolved on CI runners) cannot be reached from a world's own network;
# the keeper sends every lookup of a world through its relay anyway.
if grep -qE '^nameserver[[:space:]]+(127\.|::1)' /w/base/etc/resolv.conf; then
  echo 'nameserver 1.1.1.1' > /w/base/etc/resolv.conf
fi
mount -t proc proc /w/base/proc
mount --bind /dev /w/base/dev
chroot /w/base sh -c 'export DEBIAN_FRONTEND=noninteractive; apt-get -qq update && apt-get -qq install -y --no-install-recommends git curl ca-certificates python3 python3-venv python3-pip nodejs npm make gcc g++ pkg-config unzip xz-utils procps >/dev/null'
chroot /w/base apt-get clean
umount /w/base/dev /w/base/proc
git_ok=$(chroot /w/base sh -c 'git config --system user.name odgra; git config --system user.email odgra@localhost; node --version; python3 --version')
echo "$git_ok"
apt-get clean
rm -rf /var/lib/apt/lists/*
fstrim /w
sync
