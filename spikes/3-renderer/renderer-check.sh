# Compares each browser process with the container itself. Only real browser processes are
# matched (by executable), otherwise this script finds its own command line.
c=$(readlink /proc/$$/ns/user); n=$(readlink /proc/$$/ns/net)
# A page process lives for about 0.1 s, so keep looking for up to 20 s.
seen=0; end=$((SECONDS+20)); while [ $seen -lt 5 ] && [ $SECONDS -lt $end ]; do
for d in /proc/[0-9]*; do
  case "$(cat $d/comm 2>/dev/null)" in chrome*|headless*) ;; *) continue;; esac
  a=$(tr '\0' ' ' < $d/cmdline)
  case "$a" in *" --no-sandbox"*) echo "   FAIL: started with --no-sandbox";; esac
  case "$a" in *--type=renderer*)
    [ "$(readlink $d/ns/user)" != "$c" ] && u=separate || u=SHARED
    [ "$(readlink $d/ns/net)" != "$n" ] && w=separate || w=SHARED
    echo "   page process: user namespace $u, network namespace $w"; seen=$((seen+1));; esac
done
done
[ $seen -gt 0 ] || echo "   NO PAGE PROCESS SEEN: this check proves nothing"
