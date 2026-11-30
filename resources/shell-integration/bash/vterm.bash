# vTerminal shell integration for bash: OSC 7 (cwd) and OSC 133 (prompt marks).
#
# bash runs as a real login shell (`bash -l`, `shopt login_shell` on, `logout` and
# ~/.bash_logout work). vTerminal's .bash_profile (next to this file) reads the user's own login
# file and then sources this one, so the hooks are installed after everything the user's files
# do. The user's dotfiles are never modified; nothing of vTerminal's stays in the environment.
#
# Every hook keeps $? and $_ for whatever runs after it, and survives `set -e` and `set -u`.
# Hooks are called as `__vterm_hook "$_" && __vterm_ok "$_"`: $_ (the last argument) is handed
# on either way, and a failing status, being handed on, ends no shell with errexit (not the last
# command of an && list). Hooks are chained with what is there: bash-preexec's preexec/precmd
# arrays (used by starship and atuin) when loaded, an existing DEBUG trap otherwise; on bash 4.4
# and newer PS0 replaces the DEBUG trap altogether. Works with macOS's bash 3.2.

__vterm_ran=0
__vterm_at_prompt=0
# Never holds elements: `${__vterm_mark[expr]-}` evaluates expr (an assignment) and expands to
# nothing, which lets prompt strings set a flag in this shell.
__vterm_mark=()
# Appended to PS1: marks the end of the prompt; showing it means "at the prompt".
__vterm_ps1_mark='${__vterm_mark[__vterm_at_prompt=1]-}\[\033]133;B\007\]'

# Returns $1: a hook's last command, which hands on $? (and, as the last argument, $_).
__vterm_set_status() {
  return "${1:-0}"
}

# The second half of a hook call.
__vterm_ok() {
  :
}

__vterm_osc7() {
  # Byte by byte (LC_ALL=C), percent-encoded; `& 255` because bash 3.2 sign-extends bytes >= 0x80.
  local LC_ALL=C
  local encoded='' ch i code hex
  for ((i = 0; i < ${#PWD}; i++)); do
    ch=${PWD:i:1}
    case $ch in
      [A-Za-z0-9/._~-]) encoded+=$ch ;;
      *)
        printf -v code '%d' "'$ch"
        printf -v hex '%%%02X' "$((code & 255))"
        encoded+=$hex
        ;;
    esac
  done
  printf '\033]7;file://%s%s\007' "${HOSTNAME-}" "$encoded"
}

# The end of the last command (if one ran) and the start of the prompt.
__vterm_prompt_starts() {
  if [ "$__vterm_ran" = 1 ]; then
    printf '\033]133;D;%s\007' "$1"
  fi
  __vterm_ran=0
  # Not at the prompt until PS1 is shown: commands in PROMPT_COMMAND and command substitutions
  # are no command lines of the user.
  __vterm_at_prompt=0
  __vterm_osc7
  printf '\033]133;A\007'
}

# Prompt frameworks may rebuild PS1 in their prompt command: added again where missing.
__vterm_mark_ps1() {
  case $PS1 in
    *"$__vterm_ps1_mark"*) ;;
    *) PS1+=$__vterm_ps1_mark ;;
  esac
}

# First in PROMPT_COMMAND ($1: the $_ before it).
__vterm_precmd() {
  local ret=$?
  __vterm_prompt_starts "$ret"
  __vterm_set_status "$ret" "${1-}"
}

# Last in PROMPT_COMMAND.
__vterm_prompt_ready() {
  local ret=$?
  # Without promptvars PS1 cannot say when it is shown; now is the closest.
  shopt -q promptvars || __vterm_at_prompt=1
  __vterm_mark_ps1
  __vterm_set_status "$ret" "${1-}"
}

# A command line the user entered starts. (Not a `bind -x` widget: bash runs its command, and
# the DEBUG trap for it, while the line is still being edited — READLINE_LINE is set then.)
__vterm_command_starts() {
  [ -z "${READLINE_LINE+set}" ] || return 0
  __vterm_at_prompt=0
  __vterm_ran=1
  printf '\033]133;C\007'
}

# DEBUG trap (bash < 4.4 without bash-preexec): $1 is the $_ before the trap.
__vterm_preexec() {
  local ret=$?
  if [ "$__vterm_at_prompt" = 1 ] && [ -z "${COMP_LINE-}" ]; then
    case $BASH_COMMAND in
      __vterm_*) ;;
      *) __vterm_command_starts ;;
    esac
  fi
  __vterm_set_status "$ret" "${1-}"
}

# bash-preexec hooks (it hands on $? and $_ itself, and they must not fail under errexit).
__vterm_bp_preexec() {
  __vterm_command_starts
  return 0
}
__vterm_bp_precmd() {
  __vterm_prompt_starts "$?"
  __vterm_mark_ps1
  return 0
}

# PROMPT_COMMAND is a list since bash 5.1 (every element runs); before, only its string runs.
# (`${#PROMPT_COMMAND[@]}` is no test: it fails for a plain string under `set -u`.)
__vterm_pc_is_list() {
  ((BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1))) || return 1
  case $(builtin declare -p PROMPT_COMMAND 2>/dev/null) in
    'declare -a'*) return 0 ;;
  esac
  return 1
}

# The DEBUG trap for bash < 4.4, chained with the user's. It is set by .bash_profile at its top
# level (inside a function or a sourced file bash 3.2 restores the old one afterwards); this
# turns `trap -p DEBUG` in $__vterm_trap into the new trap.
__vterm_trap_arg() {
  __vterm_trap=${2-}
}
__vterm_chain_debug() {
  case $__vterm_trap in
    'trap -- '*) builtin eval "__vterm_trap_arg ${__vterm_trap#trap }" ;;
    *) __vterm_trap= ;;
  esac
  __vterm_trap="__vterm_preexec \"\$_\" && __vterm_ok \"\$_\"${__vterm_trap:+
$__vterm_trap}"
}

# Set when .bash_profile must install the DEBUG trap.
__vterm_needs_debug_trap=

if [ -n "${bash_preexec_imported-}${__bp_imported-}" ] || declare -F __bp_preexec_invoke_exec >/dev/null; then
  # bash-preexec (starship, atuin, …): join its hook lists, leave PROMPT_COMMAND and DEBUG alone.
  precmd_functions+=(__vterm_bp_precmd)
  preexec_functions+=(__vterm_bp_preexec)
else
  # An exported PROMPT_COMMAND would carry our hooks into every program started here (and fail
  # in a child bash): it stays this shell's own.
  builtin export -n PROMPT_COMMAND
  # The user's prompt commands keep their place between ours.
  if __vterm_pc_is_list; then
    PROMPT_COMMAND=(
      '__vterm_precmd "$_" && __vterm_ok "$_"'
      "${PROMPT_COMMAND[@]}"
      '__vterm_prompt_ready "$_" && __vterm_ok "$_"'
    )
  else
    # Before bash 5.1 only the string runs. Newlines, not semicolons: the user's string may
    # end in ";" or "&".
    PROMPT_COMMAND="__vterm_precmd \"\$_\" && __vterm_ok \"\$_\"${PROMPT_COMMAND:+
$PROMPT_COMMAND}
__vterm_prompt_ready \"\$_\" && __vterm_ok \"\$_\""
  fi
  if ((BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4))); then
    # PS0 is shown when a command line was read, before it runs: no DEBUG trap needed.
    PS0='${__vterm_mark[__vterm_ran=1]-}'$'\033]133;C\007'"${PS0-}"
  else
    __vterm_needs_debug_trap=1
  fi
fi
