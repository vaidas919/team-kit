#!/bin/bash
# Looks whether everything stands as it should; changes nothing in the team.
set -u; export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
S=$(cd "$(dirname "$0")" && pwd); . "${TEAM_CONF:-$S/team.conf}"; B=$TEAM_HOME/TeamBox; BAD=0
. "$S/platform.sh"; D(){ docker --host "$SOCK" "$@" 2>/dev/null; }
t(){ local n=$1; shift; if "$@" >/dev/null 2>&1; then echo "   ok    $n"; else echo "   FAULT $n"; BAD=$((BAD+1)); fi; }
up(){ [ "$(D inspect -f '{{.State.Running}}' "$1")" = true ]; }
inside(){ local n=$1 ip=(); shift; [ "$n" != agents ] || ip=(--ip "$AGENTS_NET.41"); D run --rm --network "$n" ${ip[@]+"${ip[@]}"} --entrypoint /bin/bash local/team-member:v1 -c "$*"; }
t "Docker" D version
for c in forgejo chat egress-proxy api-gateway; do t "container $c runs" up $c; done
if ! pgrep -u "$(id -u)" -f "$TEAM_ROOT/team-start" >/dev/null; then echo "   note  the team is not started; its memory starts with it"
elif [ -x "$TEAM_ROOT/memory-start" ]; then for c in memory memory-embed; do t "container $c runs" up $c; done
  t "team memory answers" D exec memory python3 -I -c 'import urllib.request as u; assert u.urlopen("http://127.0.0.1:8090/health",timeout=5).status==200'; fi
t "nothing of the machine is open to the network" bash -c "! lsof -nP -a -u $(id -un) -iTCP -sTCP:LISTEN | grep -E '^(limactl|ssh).*TCP \\*:'"
t "chat asks for its password" bash -c "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$CHAT_PORT/ | grep -qE '^(200|302|401)$'"
t "code server answers" curl -sf "http://127.0.0.1:$FORGE_PORT/api/healthz"
t "Claude Code in the member image" bash -c "docker --host $SOCK run --rm local/team-member:v1 --version | grep -q Claude"
if [ "$(head -n 1 "$B/engine" 2>/dev/null)" = codex ]; then
  t "Codex in the member image" D run --rm --entrypoint codex local/team-member:v1 --version
  t "members reach OpenAI through the proxy" inside agents "curl -s -m 20 -o /dev/null -w '%{http_code}' -x http://$AGENTS_NET.10:3129 https://auth.openai.com/ | grep -qE '^[2-4]'"
  t "Codex login there" test -s "$B/codex-login/auth.json"
else t "members reach Anthropic through the proxy" inside agents "curl -s -m 20 -o /dev/null -w '%{http_code}' -x http://$AGENTS_NET.10:3129 https://api.anthropic.com/v1/models | grep -q 401"
fi
t "members reach nothing else" inside agents "! curl -s -m 8 -o /dev/null -x http://$AGENTS_NET.10:3129 https://example.com && ! curl -s -m 5 -o /dev/null https://example.com"
# "refused" would mean the packet got there; only silence (the firewall dropped it) counts
SPOTS="$HOST_IP:$FORGE_PORT $HOST_IP:22"; [ "$OS" = mac ] || SPOTS="$SPOTS $AGENTS_NET.1:22 $AGENTS_NET.1:$FORGE_PORT 172.17.0.1:22"
t "members do not reach this computer" inside agents "python3 -I -c 'import socket,sys
for x in sys.argv[1:]:
    h,p=x.split(chr(58))
    try: socket.create_connection((h,int(p)),2); sys.exit(1)
    except socket.timeout: pass
    except OSError as e: sys.exit(e.errno not in (101,113))' $SPOTS"
t "start programs in $TEAM_ROOT (step 8 of install.sh: an administrator copies them)" test -x "$TEAM_ROOT/team-start"
if [[ $TEAM_ROOT != "$TEAM_HOME"/* ]] && [ -e "$TEAM_ROOT/team-start" ]; then t "start programs belong to root" bash -c "[ \$(perl -e 'print((stat shift)[4])' '$TEAM_ROOT/team-start') = 0 ]"; fi
for f in "$B/codex-login/auth.json" "$B/gateway/api.key" "$B/chat-host/secret/password"; do [ ! -e "$f" ] || t "$(basename "$f") is private" bash -c "[ \$(perl -e 'printf q(%o), (stat shift)[2] & 0777' '$f') = 600 ]"; done
t "safety check lets members start" "$TEAM_HOME/.agent-audit/agent-oversight.sh" --quiet
[ $BAD = 0 ] && echo "   everything stands" || { echo "   $BAD fault(s)"; exit 1; }
