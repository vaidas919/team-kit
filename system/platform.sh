# What differs between the systems. install.sh, check.sh and linux/prepare read it; TEAM_HOME comes from team.conf.
case "$(uname -s)" in
  Darwin) OS=mac; SOCK="unix://$TEAM_HOME/.colima/team-vm/docker.sock"; BIN=/opt/homebrew/bin; DOCKER=$BIN/docker; OLLAMA=$BIN/ollama; HOMES=/Users; ROOTGRP=wheel
          HOST_IP=192.168.5.2; WINDOW_IP=127.0.0.1; FORGE_IP=$HOST_IP; FORGE_IN=$FORGE_PORT; VM_DATA=$TEAM_HOME/.colima;;
  Linux)  OS=linux; SOCK=unix:///var/run/docker.sock; BIN=/usr/local/bin; DOCKER=/usr/bin/docker; OLLAMA=$(command -v ollama || echo /usr/local/bin/ollama); HOMES=/home; ROOTGRP=root
          HOST_IP=10.213.46.1; WINDOW_IP=$HOST_IP; FORGE_IP=172.19.0.11; FORGE_IN=3000; VM_DATA=/var/lib/docker;;
  *) echo "STOP: this kit runs on macOS, Linux and Windows with WSL2 (inside WSL2 it is Linux)"; exit 1;;
esac
