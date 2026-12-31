# The program of a worker's Terminal window (docs/specs/task-conversation.md, "A worker's window in Terminal"). `$2` is
# the program that worker sessions run, `claude`. It is started with the arguments that the start order at the path `$1`
# gives, and each time it has ended with those of the order that the server has left in the same folder under this
# script's process ID. Without an order the script ends, and nothing is left in the tab. `$3`, which it does not read,
# names the pool and the slot the window is for: the server finds the slot's windows by it among the running processes.
#
# An order ("Start order") is a text of lines: `1`, its version; the time it was written, in whole seconds since
# 1970-01-01 UTC; then the arguments, each on a line of its own. src/start-orders.ts writes them.
#
# The function is called on the last line, so the shell has read the whole file before it runs any of it: an update of
# the plugin does not change what an open window runs.
main() {
  order=$1
  program=$2
  orders=${order%/*}
  status=1
  # One left for an earlier process that had this process ID.
  rm -f "$orders/$$"
  # The server takes an order back by deleting it. Of its deletion and this renaming only one succeeds.
  while mv -f "$order" "$order.taken" 2>/dev/null; do
    exec 3<"$order.taken" || break
    rm -f "$order.taken"
    IFS= read -r version <&3
    IFS= read -r written <&3
    set --
    while IFS= read -r argument <&3; do set -- "$@" "$argument"; done
    exec 3<&-
    [ "$version" = 1 ] || break
    # Only digits reach the calculation below: the shell evaluates what a variable in it holds.
    case $written in '' | *[!0-9]*) break ;; esac
    # The first order is named by the window's own command, so a shell that was slow to start still gets its session.
    [ "$order" != "$orders/$$" ] || [ $(($(date +%s) - written)) -le 60 ] || break
    "$program" "$@"
    status=$?
    # What a session that was killed left of its terminal settings.
    stty sane 2>/dev/null
    order=$orders/$$
  done
  exit "$status"
}
main "$@"
