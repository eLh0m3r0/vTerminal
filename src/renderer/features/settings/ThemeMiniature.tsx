import type { Theme } from '@shared/themes';

/**
 * A miniature window painted with the theme's own colours and surface hierarchy: side panel,
 * chrome bar with the active tab in the work area's tone, and the work area itself.
 */
export function ThemeMiniature({ theme }: { readonly theme: Theme }): React.JSX.Element {
  const { ui, terminal, syntax, workspace } = theme;
  return (
    <span className="theme-mini" style={{ background: ui.sidebar }} aria-hidden="true">
      <span
        className="theme-mini__sidebar"
        style={{ background: ui.sidebar, borderColor: ui.border }}
      >
        <span className="theme-mini__lights">
          <span style={{ background: ui.danger }} />
          <span style={{ background: ui.warning }} />
          <span style={{ background: ui.success }} />
        </span>
        <span className="theme-mini__row" style={{ background: ui.selected }}>
          <span style={{ background: workspace.blue }} />
        </span>
        <span className="theme-mini__row">
          <span style={{ background: workspace.green }} />
        </span>
        <span className="theme-mini__row">
          <span style={{ background: workspace.orange }} />
        </span>
      </span>
      <span className="theme-mini__main">
        <span
          className="theme-mini__tabs"
          style={{ background: ui.chrome, borderColor: ui.border }}
        >
          <span style={{ background: ui.paneHeader, boxShadow: `0 0 0 1px ${ui.border}` }} />
          <span style={{ background: ui.hover }} />
        </span>
        <span className="theme-mini__term" style={{ background: terminal.background }}>
          <span className="theme-mini__line">
            <span style={{ background: terminal.green, width: '18%' }} />
            <span style={{ background: terminal.foreground, width: '34%' }} />
          </span>
          <span className="theme-mini__line">
            <span style={{ background: syntax.keyword, width: '14%' }} />
            <span style={{ background: syntax.function, width: '22%' }} />
            <span style={{ background: syntax.string, width: '26%' }} />
          </span>
          <span className="theme-mini__line">
            <span style={{ background: syntax.comment, width: '46%' }} />
          </span>
          <span className="theme-mini__line">
            <span style={{ background: terminal.blue, width: '12%' }} />
            <span style={{ background: terminal.yellow, width: '20%' }} />
            <span style={{ background: terminal.red, width: '10%' }} />
          </span>
          <span className="theme-mini__line">
            <span style={{ background: ui.accent, width: '8%' }} />
            <span style={{ background: terminal.cursor, width: '3%' }} />
          </span>
        </span>
      </span>
    </span>
  );
}
