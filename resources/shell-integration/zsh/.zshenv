# vTerminal shell integration for zsh. vTerminal starts zsh with ZDOTDIR pointing here, so zsh
# reads this file instead of the user's .zshenv. It gives ZDOTDIR back right away — every other
# startup file, the user's and the system's, is then read by zsh itself, exactly as without
# vTerminal — sources the user's .zshenv at top level (as zsh would), and for interactive shells
# loads the hooks, which register themselves at the first prompt. The user's dotfiles are never
# modified. Builtins are quoted: aliases, even of builtins, cannot interfere.
#
# Inherent to wrapping .zshenv (and only while the user's .zshenv runs): $_vterm_dir is set, and
# ZSH_EVAL_CONTEXT / funcstack show one extra "file" level.
_vterm_dir="$ZDOTDIR"

# The user's ZDOTDIR (exported, as it came from the environment), or none.
if [[ -n "${_VTERM_USER_ZDOTDIR+set}" ]]; then
  'builtin' 'export' ZDOTDIR="$_VTERM_USER_ZDOTDIR"
  'builtin' 'unset' '_VTERM_USER_ZDOTDIR'
else
  'builtin' 'unset' 'ZDOTDIR'
fi

# The user's .zshenv, from where zsh reads it: an unset ZDOTDIR means $HOME; unreadable files and
# directories are skipped. $0 must be the shell's name, as zsh shows it to startup files:
# POSIX_ARGZERO gives exactly that while FUNCTION_ARGZERO keeps whatever state the user's file
# leaves it in. POSIX_ARGZERO itself goes back to its previous state (off unless the environment
# set it) — a .zshenv that turns it on deliberately is the one case this cannot tell apart.
if [[ -r "${ZDOTDIR-$HOME}/.zshenv" && ! -d "${ZDOTDIR-$HOME}/.zshenv" ]]; then
  if [[ -o posix_argzero ]]; then _vterm_pa=1; else _vterm_pa=0; fi
  'builtin' 'setopt' 'posix_argzero'
  'builtin' 'source' -- "${ZDOTDIR-$HOME}/.zshenv"
  _vterm_status=$?
  (( _vterm_pa )) || 'builtin' 'unsetopt' 'posix_argzero'
  'builtin' 'unset' '_vterm_pa'
else
  _vterm_status=0
fi

# Our part runs with zsh's default options whatever the user's file set (the emulation sticks to
# the functions it defines). The user file's exit status is what the next startup file sees.
'builtin' 'emulate' 'zsh' '-o' 'no_aliases' '-c' '
  () {
    builtin unset _vterm_status
    if [[ -o interactive ]]; then
      builtin source -- "$_vterm_dir/vterm-integration.zsh"
    fi
    builtin unset _vterm_dir
    builtin return $1
  } $_vterm_status
'
