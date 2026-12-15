import { Marked } from "marked";
import katex from "katex";
import "katex/dist/katex.min.css";
function escape(s:string){return s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));}
function math(text:string,displayMode:boolean){
    try{return katex.renderToString(text,{displayMode,throwOnError:false,trust:false,maxExpand:100,maxSize:20,strict:"ignore"});}
    catch{return escape(text);}
}
const md=new Marked({
    gfm:true,breaks:true,
    renderer:{
        html(token){return escape(token.text);},
        // Model output is untrusted: do not load images, execute HTML, or create active links.
        image(token){return escape(token.text);},
        link(token){return this.parser.parseInline(token.tokens);}
    },
    extensions:[
        {name:"displayMath",level:"block",start(src){const m=src.match(/(?:^|\n)(?:\\\[|\$\$)/);return m?.index;},
         tokenizer(src){const m=src.match(/^(?:\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$)[ \t]*(?:\n|$)/);if(m)return {type:"displayMath",raw:m[0],text:m[1]??m[2]};},
         renderer(token){return "<div class=\"agent-math\">"+math(token.text,true)+"</div>";}},
        {name:"inlineMath",level:"inline",start(src){const m=src.match(/\\\(|\$(?!\s|\$)/);return m?.index;},
         tokenizer(src){const m=src.match(/^(?:\\\(([^\n]+?)\\\)|\$(?!\s|\$)([^$\n]+?)\$)/);if(m)return {type:"inlineMath",raw:m[0],text:m[1]??m[2]};},
         renderer(token){return math(token.text,false);}}
    ]
});
export function renderMarkdown(target:HTMLElement,raw:string){
    // Marked's raw HTML, links and images are overridden above. KaTeX trust is disabled.
    try{target.innerHTML=md.parse(raw,{async:false}) as string;target.classList.add("agent-markdown");}
    catch{target.textContent=raw;target.classList.remove("agent-markdown");}
}
export async function copyText(value:string){
    try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(value);return;}}catch{}
    // Clipboard API is unavailable on ordinary HTTP NAS addresses.
    const area=document.createElement("textarea");
    const focus=document.activeElement as HTMLElement;
    area.value=value;area.style.cssText="position:fixed;left:-9999px;top:0;opacity:0";
    document.body.append(area);area.select();
    try{if(!document.execCommand("copy"))throw Error("复制被浏览器拒绝，请手动选择文本");}
    finally{area.remove();focus?.focus();}
}
export function downloadText(name:string,content:string,type="text/plain"){
    const url=URL.createObjectURL(new Blob([content],{type:type+";charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
}
