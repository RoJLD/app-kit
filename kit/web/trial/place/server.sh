#!/bin/sh
# The server's part of the trial (rehearse.ts makes the folder): installed, asked, copied, its data lost, restored, a
# version that does not start, and all taken off at the end. For a throwaway Linux with systemd, as root: it makes an
# account and services, and removes them.
#
#   sh server.sh <the carnet-essai-server folder> <answers.json>        NODE=<path of a Node 24> when it is not on the PATH
set -eu
[ "$(id -u)" = 0 ] || { echo "run it as root" >&2; exit 2; }
APP=carnet-essai
ORIGIN=https://carnet.example.org
BASE=http://127.0.0.1:8799
NODE=${NODE:-$(command -v node)}
export NODE
ASK=$(cd "$(dirname "$0")" && pwd)/ask.mjs
WORK=$(mktemp -d)
# The folder's name, as the kit says it.
HUB=$(sed -n 's/^export const HUB_FOLDER = "\([a-z-]*\)";$/\1/p' "$(dirname "$ASK")/../../src/hub/folder.ts")
[ -n "$HUB" ] || { echo "the kit's src/hub/folder.ts is not beside this trial" >&2; exit 2; }
[ ! -e /opt/$HUB/$APP ] || { echo "$APP is already here: not a throwaway" >&2; exit 2; }
clean() {
  systemctl disable --now $APP $APP-copy.timer >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/$APP.service /etc/systemd/system/$APP-copy.service /etc/systemd/system/$APP-copy.timer
  systemctl daemon-reload
  rm -rf /opt/$HUB/$APP /opt/$HUB/$APP.former /var/lib/$HUB/$APP "$WORK"
  rmdir /opt/$HUB /var/lib/$HUB 2>/dev/null || true
  userdel app-$APP 2>/dev/null || true
}
trap clean EXIT
cp -R "$1" "$WORK/carried"; cp "$2" "$WORK/answers.json"
cd "$WORK/carried"
same() {
  KEY=$(sh install.sh key | sed -n 's/.*127.*#key=\([A-Za-z0-9_-]*\) or.*/\1/p')
  "$NODE" "$ASK" $BASE "$WORK/answers.json" --origin $ORIGIN --key "$KEY" "$@"
}

echo "== a Node the service could not start: snap's, one in a person's folder"
mkdir "$WORK/bin"; cp "$(readlink -f "$NODE")" "$WORK/bin/snap"; ln -s "$WORK/bin/snap" "$WORK/node"
MINE=$(mktemp -d /root/trial-node.XXXXXX); cp "$WORK/bin/snap" "$MINE/node"
for n in "$WORK/node" "$MINE/node"; do
  code=0; NODE=$n sh install.sh > "$WORK/said" 2>&1 || code=$?
  cat "$WORK/said"
  [ $code = 2 ] && grep -q "could not start it" "$WORK/said" || { rm -rf "$MINE"; echo "$n was taken" >&2; exit 1; }
done
rm -rf "$MINE"
echo "== the plan, then the installation"
sh install.sh
[ ! -e /opt/$HUB/$APP ] || { echo "the plan installed something" >&2; exit 1; }
sh install.sh --apply
same --compare
echo "== a note written there, then a copy, by the day's own service too"
same --add "Écrite sur le serveur"
COPY=$(sh install.sh copy | sed -n 's/^.*: \(\/.*\.db\)$/\1/p')
cp "$COPY" "$WORK/copy.db"
systemctl start $APP-copy.service
echo "== the server lost, installed again without data, and restored from the copy"
systemctl stop $APP
rm -rf /opt/$HUB/$APP /var/lib/$HUB/$APP; rm -f app.db
sh install.sh --apply
sh install.sh restore "$WORK/copy.db"
sh install.sh restore "$WORK/copy.db" --apply
same --compare
echo "== a version that does not start"
cp app/dist/server.js "$WORK/server.js"
echo 'throw new Error("a bad day");' > app/dist/server.js
if sh install.sh --apply; then echo "a version that does not start was taken" >&2; exit 1; fi
same --compare
cp "$WORK/server.js" app/dist/server.js
echo "== the next version, its data left as it is"
sh install.sh --apply
same --compare
echo "== who can read it"
stat -c '%a %U %n' /var/lib/$HUB/$APP /var/lib/$HUB/$APP/app.db
ss -ltn | grep 8799
echo "== done"
