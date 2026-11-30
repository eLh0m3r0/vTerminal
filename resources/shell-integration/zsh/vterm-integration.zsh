# vTerminal shell integration for zsh: OSC 7 (cwd) and OSC 133 (prompt marks). Loaded by .zshenv
# with `emulate zsh -c`, so these functions always run with zsh's default options, whatever the
# user's configuration sets. Every hook returns 0: zsh hands $? and $pipestatus to each hook and
# to the prompt as they were (a non-zero return would only set off TRAPZERR / ERR_EXIT). The
# prompt path forks nothing.
#
# The hooks register at the first prompt — after .zprofile, .zshrc and .zlogin — so they come
# after the user's own hooks and prompt themes, which may rebuild PS1 in their precmd. Two things
# in a configuration could still defeat that, and both are covered:
#   - a .zshrc that assigns `precmd_functions=(…)` / `preexec_functions=(…)` (instead of adding
#     to them) drops whatever was registered before: a line-init hook of the line editor
#     (add-zle-hook-widget, the cooperative way) registers the hooks at the first prompt instead
#     and puts them back whenever they were dropped;
#   - a prompt theme whose precmd runs after ours (powerlevel10k registers in .zshrc, after our
#     first-prompt hook) rebuilds PS1 without the end-of-prompt mark: the line-init hook, which
#     runs with the cursor exactly at the end of the drawn prompt, emits 133;B there instead.

_vterm_osc7() {
  builtin local LC_ALL=C
  builtin local encoded='' ch i hex
  if [[ "$PWD" != *[^A-Za-z0-9/._~-]* ]]; then
    encoded=$PWD
  else
    # Byte by byte, percent-encoded (printf -v: no command substitution, no fork).
    for (( i = 1; i <= ${#PWD}; i++ )); do
      ch="${PWD[i]}"
      if [[ "$ch" == [A-Za-z0-9/._~-] ]]; then
        encoded+="$ch"
      else
        builtin printf -v hex '%%%02X' "'$ch"
        encoded+=$hex
      fi
    done
  fi
  builtin printf '\e]7;file://%s%s\a' "${HOST}" "$encoded"
}

_vterm_precmd() {
  _vterm_prompt_starts $?
}

# The end of the last command (its status in $1), the cwd and the start of the prompt.
_vterm_prompt_starts() {
  if [[ -n "${_vterm_running-}" ]]; then
    builtin printf '\e]133;D;%s\a' "$1"
  fi
  _vterm_running=
  _vterm_osc7
  builtin printf '\e]133;A\a'
  # Mark the end of the prompt; prompt themes may rebuild PS1 on every precmd.
  if [[ "$PS1" != *$'\e]133;B'* ]]; then
    PS1="$PS1"$'%{\e]133;B\a%}'
  fi
  _vterm_prompted=1
  builtin return 0
}

_vterm_preexec() {
  _vterm_running=1
  builtin printf '\e]133;C\a'
  builtin return 0
}

# Our hooks at the end of the hook lists (where a list was replaced, back into it).
_vterm_register() {
  precmd_functions=(${precmd_functions:#_vterm_deferred_init})
  if (( ! ${precmd_functions[(I)_vterm_precmd]} )); then
    precmd_functions+=(_vterm_precmd)
  fi
  if (( ! ${preexec_functions[(I)_vterm_preexec]} )); then
    preexec_functions+=(_vterm_preexec)
  fi
  builtin return 0
}

# Runs once, as a precmd hook: moves the real hooks to the end of the hook lists (zsh runs a
# copy of the list, so this prompt still needs our precmd called directly).
_vterm_deferred_init() {
  builtin local ret=$?
  _vterm_register
  builtin unfunction _vterm_deferred_init
  _vterm_prompt_starts $ret
}

# Line editor start (a new command line, not a continuation line or vared).
_vterm_line_init() {
  [[ "${CONTEXT-}" == start ]] || builtin return 0
  if (( ${+functions[_vterm_deferred_init]} )); then
    # The first-prompt hook was dropped with a replaced precmd_functions: this prompt was drawn
    # without marks; from the next one on they are there.
    builtin unfunction _vterm_deferred_init
    _vterm_osc7
  elif [[ -n "${_vterm_prompted-}" && "$PS1" != *$'\e]133;B'* ]]; then
    # Our precmd ran, but something after it rebuilt PS1 without the mark.
    builtin printf '\e]133;B\a'
  fi
  _vterm_prompted=
  _vterm_register
  builtin return 0
}

builtin typeset -ga precmd_functions preexec_functions
precmd_functions+=(_vterm_deferred_init)
# The line editor module loads only after the startup files; interactive zsh loads it anyway.
if builtin zmodload zsh/zle 2>/dev/null; then
  builtin autoload -Uz add-zle-hook-widget
  add-zle-hook-widget line-init _vterm_line_init
fi
