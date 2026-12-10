// A Redocly decorator for the rendered REST reference. Redoc renders a security
// scheme's description as Markdown, so a placeholder the service writes bare,
// such as <token> in "Authorization: Bearer <token>", becomes an unclosed HTML
// element: the word disappears from the page and the HTML minifier warns. This
// puts each bare <word> in backticks at build time, so it shows as code. The
// committed snapshot in openapi/ stays as the service generated it.
const BARE_PLACEHOLDER = /(?<!`)<([A-Za-z_][A-Za-z0-9_-]*)>(?!`)/g;

module.exports = {
  id: 'aran',
  decorators: {
    oas3: {
      'quote-placeholders': () => ({
        SecurityScheme: {
          leave(scheme) {
            if (typeof scheme.description === 'string') {
              scheme.description = scheme.description.replace(BARE_PLACEHOLDER, '`<$1>`');
            }
          },
        },
      }),
    },
  },
};
