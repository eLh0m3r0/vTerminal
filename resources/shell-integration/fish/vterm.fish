# vTerminal shell integration for fish (loaded with --init-command after the user's config).
# $hostname is the machine's name (no process per cd); every handler keeps $status as it was.
#
# fish 4 does this itself: prompt marks (OSC 133) with its `mark-prompt` feature, and the
# working directory (OSC 7) from its __fish_update_cwd_osc (in fish 3, __update_cwd_osc for some
# terminals). Whatever fish sends itself is not sent a second time.

# fish defines its OSC 7 handler with its interactive setup, at the first prompt: checked then.
function __vterm_osc7 --on-variable PWD
    set -l last $status
    if not functions -q __fish_update_cwd_osc; and not functions -q __update_cwd_osc
        printf '\e]7;file://%s%s\a' $hostname (string escape --style=url -- $PWD)
    end
    return $last
end

function __vterm_first_prompt --on-event fish_prompt
    set -l last $status
    functions -e __vterm_first_prompt
    __vterm_osc7
    return $last
end

# (`status test-feature` fails for a feature this fish does not know.)
if not status test-feature mark-prompt 2>/dev/null
    function __vterm_prompt_start --on-event fish_prompt
        set -l last $status
        if set -q __vterm_ran
            printf '\e]133;D;%s\a' $__vterm_status
            set -e __vterm_ran
        end
        printf '\e]133;A\a'
        return $last
    end

    function __vterm_preexec --on-event fish_preexec
        set -l last $status
        set -g __vterm_ran 1
        printf '\e]133;C\a'
        return $last
    end

    function __vterm_postexec --on-event fish_postexec
        set -g __vterm_status $status
        return $__vterm_status
    end
end
