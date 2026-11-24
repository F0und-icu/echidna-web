import MarkdownIt from '/assets/guidance/markdown-it.js';

const markdown = new MarkdownIt({html:false});
markdown.renderer.rules.table_open = () => '<div class="markdown-table"><table>\n';
markdown.renderer.rules.table_close = () => '</table></div>\n';
markdown.validateLink = href => URL.canParse(href, document.baseURI)
  && ['http:', 'https:', 'mailto:'].includes(new URL(href, document.baseURI).protocol);
// Display image descriptions without requesting files or contacting remote hosts.
markdown.renderer.rules.image = (tokens, i, options, env, renderer) =>
  markdown.utils.escapeHtml(renderer.renderInlineAsText(tokens[i].children!, options, env));

export function renderMarkdown(target: HTMLElement, source: string) {
  target.innerHTML = markdown.render(source);
}
