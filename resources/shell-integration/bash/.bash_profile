# vTerminal: the login file bash reads in a vTerminal terminal (see vterm.bash).
#
# bash runs as a real login shell (`bash -l`) with HOME pointing to this folder for its start
# only: /etc/profile runs as usual, then this file puts HOME back, reads the user's own login
# file exactly as bash would (~/.bash_profile, else ~/.bash_login, else ~/.profile) and installs
# the integration *after* it, so nothing the user's files do (assigning PROMPT_COMMAND, a prompt
# framework, bash-preexec) can lose it. Nothing of vTerminal's stays in the environment.
#
# The app only uses this file when it knows the user's HOME (otherwise it starts plain `bash -l`).
# Known limit: HOME is the integration folder until this file's first line runs, i.e. while
# /etc/profile runs; a Ctrl-C that aborts the startup there leaves that shell with the wrong HOME
# (a bash cannot be made to run a trap before its first prompt). Close such a terminal.

builtin export HOME="${_VTERM_USER_HOME:-$HOME}"
builtin unset _VTERM_USER_HOME
# bash took its default history file from the temporary HOME.
case ${HISTFILE-} in
  "${BASH_SOURCE[0]%/*}/.bash_history") HISTFILE=$HOME/.bash_history ;;
esac

# What the first prompt would see without vTerminal: the status of the login file and its last
# argument ($_, taken when the file returns: after `source`, $_ is the file's name).
__vterm_last=$_
builtin trap '__vterm_last=$_' RETURN
if [ -f "$HOME/.bash_profile" ] && [ -r "$HOME/.bash_profile" ]; then
  __vterm_profile=$HOME/.bash_profile
elif [ -f "$HOME/.bash_login" ] && [ -r "$HOME/.bash_login" ]; then
  __vterm_profile=$HOME/.bash_login
elif [ -f "$HOME/.profile" ] && [ -r "$HOME/.profile" ]; then
  __vterm_profile=$HOME/.profile
else
  __vterm_profile=
fi
# (Every command of ours names __vterm: a DEBUG trap of the user's can tell them apart.)
[ -z "$__vterm_profile" ] || builtin source "$__vterm_profile"
__vterm_status=$?
builtin trap -- "${__vterm_reset:--}" RETURN

builtin source "${BASH_SOURCE[0]%/*}/vterm.bash" __vterm
# bash < 4.4: the DEBUG trap, here at top level (bash 3.2 restores a DEBUG trap set in a sourced
# file or a function when it returns), chained with one the user's files set.
if [ -n "$__vterm_needs_debug_trap" ]; then
  __vterm_trap=$(builtin trap -p DEBUG)
  __vterm_chain_debug
  builtin trap -- "$__vterm_trap" DEBUG
fi
builtin unset __vterm_trap __vterm_needs_debug_trap
__vterm_set_status "$__vterm_status" "$__vterm_last" && __vterm_ok "$_"
