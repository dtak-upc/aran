import { describe, it, expect, afterEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { UseWithAgentsDialog } from './UseWithAgentsDialog'
import { buildMcpClientConfig, suggestBackendUrl } from '../lib/mcpConfig'
import type { DataProduct } from '../services/types'

/**
 * The connect panel that hands a user an MCP client configuration.
 *
 * The interesting bug here is not layout, it is emitting a config that does not work —
 * most plausibly a wrong `ARAN_URL`, because the page's own origin is right in a packaged
 * deployment and wrong under the Vite dev server, which proxies /api to another port. A
 * user pasting that gets a connection error pointing at the wrong thing.
 *
 * `suggestBackendUrl` is pure so that case can be asserted without a DOM; this suite runs
 * in the node `unit` project with `renderToStaticMarkup`.
 */

const PROJECT_ID = '11111111-1111-1111-1111-111111111111'

function product(overrides: Partial<DataProduct> = {}): DataProduct {
  return {
    id: 'prod-1',
    projectId: PROJECT_ID,
    name: 'papers',
    description: 'Integrated publications',
    oql: 'FIND Paper.title',
    schemaVersionId: 'sv-1',
    status: 'READY',
    snapshotId: 'snap-1',
    rowCount: 42,
    materializedAt: '2026-08-01T10:00:00Z',
    lastError: null,
    createdBy: null,
    createdAt: '2026-07-01T09:00:00Z',
    ...overrides,
  }
}

/** The component reads `window.location`; the node `unit` project has no window, so supply one. */
function withLocation(loc: Partial<Location>, fn: () => void) {
  const original = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = { location: loc }
  try {
    fn()
  } finally {
    if (original === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = original
  }
}

const PROD_LOCATION = {
  protocol: 'https:',
  hostname: 'aran.example.org',
  port: '',
  origin: 'https://aran.example.org',
}

const DEV_LOCATION = {
  protocol: 'http:',
  hostname: 'localhost',
  port: '5173',
  origin: 'http://localhost:5173',
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window
})

describe('suggestBackendUrl', () => {
  it('uses the page origin when the SPA is served by the backend', () => {
    expect(suggestBackendUrl(PROD_LOCATION)).toEqual({
      url: 'https://aran.example.org',
      isDevGuess: false,
    })
  })

  it('points past the Vite dev server, which the sidecar cannot use', () => {
    // :5173 serves the page and proxies /api to :8081. A config naming :5173 would
    // fail at connect time with an error blaming the wrong component.
    expect(suggestBackendUrl(DEV_LOCATION)).toEqual({
      url: 'http://localhost:8081',
      isDevGuess: true,
    })
  })

  it('keeps a non-default port that is not the dev server', () => {
    expect(
      suggestBackendUrl({
        protocol: 'http:',
        hostname: 'box.internal',
        port: '9000',
        origin: 'http://box.internal:9000',
      }),
    ).toEqual({ url: 'http://box.internal:9000', isDevGuess: false })
  })
})

describe('buildMcpClientConfig', () => {
  it('is valid JSON naming the URL, the project and no real secret', () => {
    const parsed = JSON.parse(buildMcpClientConfig('http://localhost:8081', PROJECT_ID))
    expect(parsed.mcpServers.aran.env.ARAN_URL).toBe('http://localhost:8081')
    expect(parsed.mcpServers.aran.env.ARAN_PROJECT).toBe(PROJECT_ID)
    expect(parsed.mcpServers.aran.env.ARAN_TOKEN).not.toMatch(/aran_pat_[A-Za-z0-9]{8,}/)
    expect(parsed.mcpServers.aran.command).toContain('aran-mcp')
  })
})

describe('UseWithAgentsDialog — the project handle', () => {
  it('names the handle the other doors use, or says it is not known instead of guessing one', () => {
    withLocation(PROD_LOCATION, () => {
      const named = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} projectHandle="papers_lab" onClose={() => {}} />,
      )
      expect(named).toContain('<code class="text-foreground">papers_lab</code>')
      // The sidecar reads ARAN_PROJECT as an id, then a handle: one name for the project at every door.
      expect(named).toContain('&quot;ARAN_PROJECT&quot;: &quot;papers_lab&quot;')
      expect(named).not.toContain('names the project by its id')
      expect(named).toContain('The sidecar, JDBC, Iceberg and the Python SDK all name the project by its handle')
      const unnamed = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(unnamed).toContain('the server did not send this project’s handle')
    })
  })
})

describe('UseWithAgentsDialog — what installing needs', () => {
  it('says first that the sidecar needs a source checkout', () => {
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      const lead = html.indexOf('Needs a source checkout of Aran: the sidecar is not published as a package yet.')
      expect(lead).toBeGreaterThan(-1)
      expect(lead).toBeLessThan(html.indexOf('use-with-agents-privacy'))
    })
  })
})

describe('UseWithAgentsDialog', () => {
  it('emits a config carrying the backend URL and the project', () => {
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).toContain('mcpServers')
      expect(html).toContain('https://aran.example.org')
      expect(html).toContain(PROJECT_ID)
      expect(html).toContain('aran-mcp')
    })
  })

  it('never puts a real token in the pasteable config', () => {
    // The placeholder must stay a placeholder: this dialog has no access to a secret
    // and must not look like it is handing one over.
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).toContain('aran_pat_')
      expect(html).not.toMatch(/aran_pat_[A-Za-z0-9]{8,}/)
    })
  })

  it('warns when the page is the dev server, and not otherwise', () => {
    withLocation(DEV_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).toContain('use-with-agents-dev-note')
    })
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).not.toContain('use-with-agents-dev-note')
    })
  })

  it('tells a VIRTUAL product the truth: ready now, nothing to refresh (V37)', () => {
    // snapshotId is null for VIRTUAL by design, forever. The old snapshot-keyed warning
    // told these users to refresh a button the row deliberately hides, while the real
    // sidecar reads a virtual product fine (V37, watched live 2026-08-27).
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog
          product={product({ accessMode: 'VIRTUAL', snapshotId: null, materializedAt: null })}
          projectId={PROJECT_ID}
          onClose={() => {}}
        />,
      )
      expect(html).toContain('use-with-agents-virtual-live')
      expect(html).not.toContain('use-with-agents-not-materialized')
      // The config a user needs is still offered.
      expect(html).toContain('mcpServers')
    })
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).not.toContain('use-with-agents-virtual-live')
    })
  })

  it('states the scoped privacy truth, never "never leaves your machine" (J6-F3)', () => {
    // The sidecar runs locally, but the rows it returns enter the agent's context, and a cloud
    // client sends that context to its model provider. The pasted READ token can read everything
    // its owner can, not only this product. Saying less than that is the claim that made an
    // engineer connect governed health data to a hosted model.
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).not.toContain('never leaves your machine')
      expect(html).toContain('use-with-agents-privacy')
      expect(html).toContain('model provider')
      expect(html).toContain('everything you can read')
    })
  })

  it('names the real install and token paths (J6-F10, UI-OD10)', () => {
    // There is no "key icon in the left rail", and a standalone install has no repository root:
    // the token lives in the avatar menu, and the sidecar installs from a source checkout until
    // wheels are published.
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).not.toContain('key icon')
      expect(html).toContain('API Tokens')
      expect(html).toContain('source checkout')
      expect(html).not.toContain('from the repository root')
    })
  })

  it('tells a VIRTUAL product what it gives up for agents, not "live" (J6-F2)', () => {
    // A virtual product recomputes from whatever the active schema points at — a month-old
    // upload included — so "serves live" overclaims (V37).
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog
          product={product({ accessMode: 'VIRTUAL', snapshotId: null, materializedAt: null })}
          projectId={PROJECT_ID}
          onClose={() => {}}
        />,
      )
      expect(html).not.toContain('serves live')
      expect(html).toContain('recomputed on every call')
      // J6-F11 made the VIRTUAL read honour `limit`; the old '1,000 rows, limit ignored' claim is retired.
      expect(html).not.toContain('ignore the agent')
    })
  })

  it('a product whose refresh is running or failed is still offered, and the panel says which build agents read', () => {
    // The sidecar serves the previous snapshot as JDBC does (aran_mcp/_products.py is_readable);
    // hiding it for the length of a refresh told the user an agent could not read it when it could.
    for (const [status, says] of [['FAILED', 'The last refresh failed.'], ['MATERIALIZING', 'A refresh is running.']] as const) {
      withLocation(PROD_LOCATION, () => {
        const html = renderToStaticMarkup(
          <UseWithAgentsDialog product={product({ status })} projectId={PROJECT_ID} onClose={() => {}} />,
        )
        expect(html, status).not.toContain('use-with-agents-not-materialized')
        const start = html.indexOf('use-with-agents-previous-build')
        expect(start, status).toBeGreaterThan(-1)
        const note = html.slice(start, html.indexOf('</div>', start))
        expect(note, status).toContain(`data-status="${status}"`)
        expect(note, status).toContain('Agents read the build of')
        // The build's time through the formatting layer: a <time> carrying the instant.
        expect(note, status).toContain('<time dateTime="2026-08-01T10:00:00Z"')
        expect(note, status).toContain(says)
      })
    }
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product({ status: 'STALE' })} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).not.toContain('use-with-agents-not-materialized')
      expect(html).not.toContain('use-with-agents-previous-build')
    })
  })

  it('a first build that is running or failed has nothing for an agent to read', () => {
    for (const status of ['FAILED', 'MATERIALIZING'] as const) {
      withLocation(PROD_LOCATION, () => {
        const html = renderToStaticMarkup(
          <UseWithAgentsDialog
            product={product({ status, snapshotId: null, materializedAt: null })}
            projectId={PROJECT_ID}
            onClose={() => {}}
          />,
        )
        expect(html, status).toContain('use-with-agents-not-materialized')
        expect(html, status).toContain('Its first build')
        if (status === 'FAILED') expect(html).toContain('Build it again from its page once the cause is fixed.')
        expect(html, status).not.toContain('use-with-agents-previous-build')
      })
    }
  })

  it('a VIRTUAL product a promote failed says its query no longer resolves and names its ways out — never "refresh" (review of C1)', () => {
    // A VIRTUAL product has no Refresh button and the backend refuses to materialize it; the only
    // thing that fails it is DataProductService.recheckVirtualProducts (NO_LONGER_PLANS).
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog
          product={product({
            accessMode: 'VIRTUAL', status: 'FAILED', snapshotId: null, materializedAt: null,
            lastError: "Its query no longer resolves against the active schema v3: Unknown class 'IPaper'",
          })}
          projectId={PROJECT_ID}
          onClose={() => {}}
        />,
      )
      const start = html.indexOf('use-with-agents-not-materialized')
      expect(start).toBeGreaterThan(-1)
      const banner = html.slice(start, html.indexOf('</div>', start))
      expect(banner).toContain('no longer resolves against the active schema')
      expect(banner).toContain('save it as a new product')
      expect(banner).toContain('promote a schema it resolves against')
      expect(banner).not.toMatch(/refresh/i)
      // Nor the READY virtual product's "ready for agents now".
      expect(html).not.toContain('use-with-agents-virtual-live')
    })
  })

  it('says how many rows one agent read returns (J6-F11)', () => {
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).toContain('use-with-agents-row-cap')
      expect(html).toMatch(/at most 500 rows/)
    })
  })

  it('says so when the product has no snapshot an agent could read', () => {
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog
          product={product({ snapshotId: null, status: 'DRAFT', materializedAt: null })}
          projectId={PROJECT_ID}
          onClose={() => {}}
        />,
      )
      expect(html).toContain('use-with-agents-not-materialized')
      expect(html).toContain('This product has no snapshot yet, so an agent cannot read it. Build it first')
    })
    withLocation(PROD_LOCATION, () => {
      const html = renderToStaticMarkup(
        <UseWithAgentsDialog product={product()} projectId={PROJECT_ID} onClose={() => {}} />,
      )
      expect(html).not.toContain('use-with-agents-not-materialized')
    })
  })
})
