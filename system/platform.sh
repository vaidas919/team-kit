# What differs between the systems. install.sh, check.sh and linux/prepare read it; TEAM_HOME comes from team.conf.
case "$(uname -s)" in
  Darwin) OS=mac; SOCK="unix://$TEAM_HOME/.colima/team-vm/docker.sock"; BIN=/opt/homebrew/bin; DOCKER=$BIN/docker; OLLAMA=$BIN/ollama; HOMES=/Users; ROOTGRP=wheel
          HOST_IP=$MAC_HOST_IP; WINDOW_IP=127.0.0.1; FORGE_IP=$HOST_IP; FORGE_IN=$FORGE_PORT; VM_DATA=$TEAM_HOME/.colima;;
  Linux)  OS=linux; SOCK=unix:///var/run/docker.sock; BIN=/usr/local/bin; DOCKER=/usr/bin/docker; OLLAMA=$(command -v ollama || echo /usr/local/bin/ollama); HOMES=/home; ROOTGRP=root
          HOST_IP=$LINUX_HOST_IP; WINDOW_IP=$HOST_IP; FORGE_IP=$EGRESS_NET.11; FORGE_IN=3000; VM_DATA=/var/lib/docker;;
  *) echo "STOP: this kit runs on macOS, Linux and Windows with WSL2 (inside WSL2 it is Linux)"; exit 1;;
esac
# settings that came later: an older team.conf works without them
: "${CODEX_VERSION:=0.180.0}" "${ENGINE:=claude}" "${LOCAL_MODEL:=qwen2.5:7b-instruct}" "${HANDBOOK:=Owner/team-handbook}"; export LOCAL_MODEL
case "$ENGINE" in claude|codex) ;; *) echo "STOP: ENGINE in team.conf must be claude or codex"; exit 1;; esac
[[ $LOCAL_MODEL =~ ^[A-Za-z0-9._:/-]+$ && $CODEX_VERSION =~ ^[A-Za-z0-9.-]+$ ]] || { echo "STOP: LOCAL_MODEL or CODEX_VERSION in team.conf has an odd sign"; exit 1; }
[[ $HANDBOOK =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || { echo "STOP: HANDBOOK in team.conf must look like Owner/team-handbook"; exit 1; }
for v in AGENTS_NET EGRESS_NET MEM_NET TRY_NET MAC_HOST_IP LINUX_HOST_IP MAC_DNS_IP PRIV_C MEMBER_HOME; do [ -n "${!v:-}" ] || { echo "STOP: team.conf has no $v. Copy the Networks block of team.conf.example into it."; exit 1; }; done
# The networks of the team, built from the prefixes in team.conf.
AGENTS_SUBNET=$AGENTS_NET.0/16; EGRESS_SUBNET=$EGRESS_NET.0/16; MEM_SUBNET=$MEM_NET.0/24; TRY_SUBNET=$TRY_NET.0/29
