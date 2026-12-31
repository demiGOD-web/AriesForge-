import { Check, Monitor, Moon, PanelLeft, Sun } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';

export function SettingsPage() {
  const { layout, setLayout, colorMode, setColorMode, showDock, setShowDock } = useTheme();

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Choose your workspace layout theme and appearance preferences for this device.
          </p>
        </div>
      </div>

      <div className="card mb-16">
        <div className="card-header">
          <h2 className="card-title">Layout theme</h2>
        </div>
        <div className="card-body">
          <div className="theme-cards">
            <button
              type="button"
              className={`theme-card ${layout === 'classic' ? 'selected' : ''}`}
              aria-pressed={layout === 'classic'}
              onClick={() => setLayout('classic')}
            >
              <div className="theme-preview theme-preview-classic" aria-hidden="true">
                <div className="theme-preview-side">
                  <div className="theme-preview-bar accent" />
                  <div className="theme-preview-bar" />
                  <div className="theme-preview-bar" />
                  <div className="theme-preview-bar" />
                </div>
                <div />
              </div>
              <div className="theme-card-head">
                <span className="toolbar">
                  <PanelLeft size={16} />
                  <span>Classic</span>
                </span>
                {layout === 'classic' ? <Check size={16} /> : null}
              </div>
              <div className="theme-card-desc">
                One sidebar with grouped navigation, a top bar with branch selector, and a full-width workspace.
              </div>
            </button>

            <button
              type="button"
              className={`theme-card ${layout === 'desktop' ? 'selected' : ''}`}
              aria-pressed={layout === 'desktop'}
              onClick={() => setLayout('desktop')}
            >
              <div className="theme-preview theme-preview-desktop" aria-hidden="true">
                <div className="theme-preview-mbar" />
                <div className="theme-preview-win" />
                <div className="theme-preview-dock" />
              </div>
              <div className="theme-card-head">
                <span className="toolbar">
                  <Monitor size={16} />
                  <span>Desktop mode</span>
                </span>
                {layout === 'desktop' ? <Check size={16} /> : null}
              </div>
              <div className="theme-card-desc">
                Mac-style desktop with brand wallpaper, top menu bar, floating window controls, date widget, and bottom app dock.
              </div>
            </button>
          </div>

          {layout === 'desktop' ? (
            <>
              <div className="spacer-md" />
              <div className="section-bar">
                <div>
                  <strong>Bottom dock</strong>
                  <div className="muted">Show the row of app icons along the bottom edge in Desktop mode.</div>
                </div>
                <div className="toolbar">
                  <button
                    type="button"
                    className={`btn btn-sm ${showDock ? 'btn-primary' : ''}`}
                    aria-pressed={showDock}
                    onClick={() => setShowDock(true)}
                  >
                    Show
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${!showDock ? 'btn-primary' : ''}`}
                    aria-pressed={!showDock}
                    onClick={() => setShowDock(false)}
                  >
                    Hide
                  </button>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Colour scheme</h2>
        </div>
        <div className="card-body">
          <div className="toolbar">
            <button
              type="button"
              className={`btn ${colorMode === 'light' ? 'btn-primary' : ''}`}
              aria-pressed={colorMode === 'light'}
              onClick={() => setColorMode('light')}
            >
              <Sun size={16} />
              <span>Light</span>
            </button>
            <button
              type="button"
              className={`btn ${colorMode === 'dark' ? 'btn-primary' : ''}`}
              aria-pressed={colorMode === 'dark'}
              onClick={() => setColorMode('dark')}
            >
              <Moon size={16} />
              <span>Dark</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
