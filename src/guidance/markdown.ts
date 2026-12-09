import MarkdownIt from '/assets/guidance/markdown-it.js';
import {mediaURL,type MediaSource} from '../conversation/media.js';

const markdown = new MarkdownIt({html:false});
markdown.renderer.rules.table_open = () => '<div class="markdown-table"><table>\n';
markdown.renderer.rules.table_close = () => '</table></div>\n';
markdown.validateLink = href => URL.canParse(href, document.baseURI)
  && (['http:', 'https:', 'mailto:'].includes(new URL(href, document.baseURI).protocol)||href.startsWith('artifact:')&&href.length>9);
markdown.renderer.rules.link_open=(tokens,i,options,env,renderer)=>{
  const token=tokens[i],href=String(token.attrGet('href')??'');
  if(href.startsWith('artifact:')) {
    const source=mediaURL(href,(env as {mediaSource?:MediaSource}|undefined)?.mediaSource);
    if(source)token.attrSet('href',source);else token.attrs=token.attrs?.filter(([key])=>key!=='href')??null;
  }
  return renderer.renderToken(tokens,i,options);
};
markdown.renderer.rules.image = (tokens, i, options, env, renderer) => {
  const token=tokens[i],alt=renderer.renderInlineAsText(token.children!,options,env);
  const source=mediaURL(String(token.attrGet('src')??''),(env as {mediaSource?:MediaSource}|undefined)?.mediaSource),escape=markdown.utils.escapeHtml;
  return source?'<a class="markdown-image-link" href="'+escape(source)+'" target="_blank" rel="noopener"><img class="markdown-image" src="'+escape(source)+'" alt="'+escape(alt)+'" loading="lazy" decoding="async"></a>':escape(alt);
};

export function renderMarkdown(target: HTMLElement, source: string, mediaSource?:MediaSource) {
  target.innerHTML = markdown.render(source,{mediaSource});
}
