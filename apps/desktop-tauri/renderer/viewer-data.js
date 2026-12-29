"use strict";
(() => {
  const t = (ko, en) => document.documentElement.lang.startsWith("en") ? en : ko;
  const node = (tag, parent, text, cls) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  };
  function button(parent, label, fn) {
    const el = node("button",parent,label);
    el.type = "button";
    el.onclick = fn;
    return el;
  }
  function icon(parent, name, label, fn) {
    const el=button(parent,null,fn);
    el.className="dv-icon";
    el.title=label;
    el.setAttribute("aria-label",label);
    el.insertAdjacentHTML("afterbegin",paneIconMarkup(name));
    return el;
  }
  function menu(parent, title, names, index, onChange) {
    const select = node("select",parent);
    select.setAttribute("aria-label",title);
    for (const name of names) node("option",select,name);
    select.selectedIndex = index;
    select.title = title;
    select.onchange = () => onChange(select.selectedIndex);
    return select;
  }
  function column(i) {
    let name = "";
    for (i++;i;i=Math.floor((i-1)/26)) name = String.fromCharCode(65+(i-1)%26)+name;
    return name;
  }
  const display = v => v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  const parse = str => JSON.parse(str, (_,v,ctx) =>
    typeof v === "number" && !Number.isSafeInteger(v) && ctx?.source ? ctx.source : v);
  const isObject = v => v && typeof v === "object" && !Array.isArray(v);
  function records(file) {
    if (!["json","jsonl","ndjson"].includes(file.format)) return file;
    const data = {...file,rows:[],columns:[],errors:[]};
    let items;
    if (file.format === "json") {
      try { data.tree = parse(file.raw); }
      catch (e) { data.error = e.message; return data; }
      if (!Array.isArray(data.tree)) return data;
      items = data.tree;
    } else {
      items = [];
      for (const [i,line] of file.raw.split(/\r?\n/).entries()) {
        if (!line.trim()) continue;
        try { items.push(parse(line)); }
        catch { data.errors.push((file.lineBase||0)+i+1); items.push({ "⚠":line }); }
      }
    }
    data.total=file.chunk ? (file.more ? undefined : file.offset+items.length) : items.length;
    const start = file.chunk ? 0 : file.offset || 0;
    const slice = items.slice(start,start+500);
    data.more=file.more || start+slice.length<items.length;
    const objects=slice.every(isObject);
    const keys=objects ? [...new Set(slice.flatMap(v=>Object.keys(v)))] : [];
    data.columns=keys.length ? keys.slice(0,128) : ["value"];
    data.clipped=keys.length>128;
    data.rows=slice.map(v=>keys.length ? data.columns.map(k=>Object.hasOwn(v,k)?display(v[k]):"") : [display(v)]);
    return data;
  }
  function tree(parent,value,key="$",open=true) {
    if (value===null || typeof value!=="object") {
      node("div",parent,key+"  "+JSON.stringify(value),"dv-leaf");
      return;
    }
    const group=node("details",parent);
    const keys=Object.keys(value);
    node("summary",group,key+"  "+(Array.isArray(value)?"["+keys.length+"]":"{"+keys.length+"}"));
    let pos=0;
    function next() {
      const end=Math.min(pos+80,keys.length);
      while(pos<end) {
        const child=keys[pos++];
        tree(group,value[child],child,false);
      }
      if(pos<keys.length) icon(group,"more",t("더 보기","Show more"),e=>{e.currentTarget.remove();next();});
    }
    group.ontoggle=()=>{if(group.open && !pos) next();};
    group.open=open;
  }
  function render(area,file,params,reload) {
    const box=node("section",area,null,"dv");
    const toolbar=node("div",box,null,"dv-tools dv-header");
    const data=records({...file,lineBase:params.dataLine});
    if(params.dataByte && data.encoding && params.dataHeader) data.columns=params.dataHeader;
    const {format,rows,columns,names,name,offset=0}=data;
    const db=["sqlite","sqlite3","db"].includes(format);
    node("strong",toolbar,format.toUpperCase());
    icon(toolbar,"refresh",t("새로고침","Refresh"),()=>reload({dataIndex:params.dataIndex,dataName:params.dataName,dataEncoding:params.dataEncoding}));
    if(data.limit || data.snapshotUnavailable) {
      node("p",box,data.limit
        ? t("미리보기 용량 초과","Preview size limit exceeded")+" ("+(data.limit/1048576)+" MiB)"
        : t("원격 SQLite 사본을 만들 수 없습니다. Python 3의 sqlite3 모듈, 파일 권한과 임시 공간을 확인하세요.",
            "Cannot create a remote SQLite snapshot. Check Python 3 sqlite3 support, permissions and temporary space."));
      return;
    }
    if(names?.length) menu(toolbar,db?t("테이블","Table"):t("시트","Sheet"),names,names.indexOf(name),
      i=>reload({dataIndex:i,dataName:names[i]}));
    if(data.encoding) {
      const options=["UTF-8","CP949"];
      menu(toolbar,t("문자 인코딩","Encoding"),options,options.indexOf(data.encoding),
        i=>reload({dataEncoding:options[i]}));
    }
    if (["csv","tsv","json","jsonl","ndjson"].includes(format))
      icon(toolbar,"code",t("소스 보기","View source"),()=>reload({},true));
    if(data.invalid || data.clipped || data.errors?.length || data.error) {
      node("div",box,[data.invalid?t("문자 인코딩을 확인하세요.","Check the encoding."):null,
        data.clipped?t("긴 셀 또는 일부 열 생략","Long cells or columns truncated"):null,
        data.errors?.length?t("오류 행 ","Invalid lines ")+data.errors.slice(0,12).join(", "):null,data.error].filter(Boolean).join(" · "),"dv-note");
    }
    const content=node("div",box,null,"dv-content");
    const tabs=[];
    const modes=node("div",toolbar,null,"dv-modes");
    function tab(symbol,label,build) {
      const btn=icon(modes,symbol,label,()=>{
        tabs.forEach(b=>b.setAttribute("aria-pressed",String(b===btn)));
        toolbar.querySelector(".dv-search-toggle")?.remove();
        content.replaceChildren();
        build();
      });
      tabs.push(btn);
    }
    const table=()=>tab("dataTable",t("표 보기","Table"),()=>grid(content,data,area,params,reload,toolbar));
    if (data.tree!==undefined) tab("tree",t("트리 보기","Tree"),()=>tree(node("div",content,null,"dv-tree"),data.tree));
    if(!data.error && (data.tree===undefined || Array.isArray(data.tree))) table();
    if (data.raw!=null) tab("dataRaw",data.chunk&&(data.more||params.dataByte)?t("구간 원문","Raw block"):t("원문","Raw"),()=>node("pre",content,data.raw,"dv-raw"));
    if (columns?.length && (db || format==="parquet")) tab("dataSchema",t("스키마","Schema"),()=>{
      const list=node("div",content,null,"dv-tree");
      columns.forEach((key,i)=>node("div",list,(i+1)+"   "+key+"   "+(data.types?.[i]||"")));
    });
    tabs[0]?.click();
  }
  function grid(parent,data,area,params,reload,toolbar) {
    const {rows,columns,offset=0}=data;
    const tools=node("div",parent,null,"dv-tools dv-search");
    tools.hidden=true;
    const search=node("input",tools);
    search.type="search";
    search.placeholder=t("불러온 행 검색","Search loaded rows");
    search.setAttribute("aria-label",search.placeholder);
    const width=Math.max(columns.length,...rows.map(r=>r.length));
    const labels=Array.from({length:width},(_,i)=>columns[i]||column(i));
    const field=menu(tools,t("검색 열","Search column"),[t("전체 열","All columns"),...labels],0,()=>refresh());
    const toggle=icon(toolbar,"search",search.placeholder,()=>{
      toolbar.hidden=true;
      tools.hidden=false;
      search.focus();
    });
    toggle.classList.add("dv-search-toggle");
    function closeSearch() {
      tools.hidden=true;
      toolbar.hidden=false;
      search.value="";
      field.selectedIndex=0;
      refresh();
      toggle.focus();
    }
    icon(tools,"close",t("검색 닫기","Close search"),closeSearch);
    tools.onkeydown=e=>{
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();closeSearch();}
    };
    let anchor,end,order=-1,direction=1,page=0,visible=[];
    const wrap=node("div",parent,null,"dv-scroll");
    const table=node("table",wrap);
    const head=node("tr",node("thead",table));
    node("th",head,"#");
    const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:"base"});
    const sorters=labels.map((label,i)=>{
      const th=node("th",head);
      const btn=button(th,label,()=>{
        direction=order===i?-direction:1;
        order=i;
        refresh();
      });
      btn.title=label+" · "+t("불러온 행 정렬","Sort loaded rows");
      return btn;
    });
    const body=node("tbody",table);
    const foot=node("div",parent,null,"dv-tools dv-foot");
    const previous=icon(foot,"pagePrevious",t("이전 페이지","Previous page"),()=>move(-1));
    const range=node("span",foot);
    const next=icon(foot,"pageNext",t("다음 페이지","Next page"),()=>move(1));
    const status=node("span",foot);
    status.setAttribute("role","status");
    const n=50;
    const file=area.dataContext?.();
    const valid=()=>area.contains(table)&&file?.current();
    function selection() {
      if(!anchor || !end)return;
      const left=Math.min(anchor.x,end.x),right=Math.max(anchor.x,end.x);
      const top=Math.min(anchor.y,end.y),bottom=Math.max(anchor.y,end.y);
      return {left,right,top,bottom};
    }
    function selectedText() {
      const {left,right,top,bottom}=selection();
      const quote=s=>/[\n\r"\t]/.test(s)?'"'+s.replaceAll('"','""')+'"':s;
      return visible.slice(top,bottom+1).map(i=>labels.slice(left,right+1).map((_,j)=>quote(rows[i][left+j]??"")).join("\t")).join("\n");
    }
    const copy=icon(foot,"copy",t("선택한 셀 복사","Copy selected cells"),()=>{if(valid()&&anchor)file.copy(selectedText());});
    const transfer=icon(foot,"draftTransfer",t("선택한 셀을 에이전트 초안에 추가","Add selected cells to an agent draft"),()=>{
      if (!valid()||!anchor)return;
      const src=file.source();
      if(!src)return;
      const {left,right,top,bottom}=selection();
      const ids=visible.slice(top,bottom+1).map(i=>i+offset+1);
      const where=[file.path,data.name,column(left)+"–"+column(right),t("행 ","Rows ")+ids.join(",")].filter(Boolean).join(" · ");
      window.wincmuxTerminalCopy.chooseTarget({
        fields:[...src.fields,["File",where]],targets:src.targets,
        async select(row,pending) {
          if(!valid())return;
          const input=await src.select(row,()=>pending()&&valid());
          if(valid())return input;
        }
      },where+"\n"+selectedText(),file.copy);
    });
    function highlight() {
      let sum=0,count=0;
      const {left,right,top,bottom}=selection();
      for(const cell of body.querySelectorAll("td")){
        const active=cell.x>=left&&cell.x<=right&&cell.y>=top&&cell.y<=bottom;
        cell.classList.toggle("dv-selected",active);
        if(active && cell.textContent.trim() && Number.isFinite(+cell.textContent)){
          sum+=+cell.textContent;count++;
        }
      }
      copy.hidden=transfer.hidden=false;
      range.hidden=true;
      status.textContent=t("선택 ","Selected ")+(right-left+1)*(bottom-top+1)+(count?" · Σ "+Number(sum.toPrecision(10))+" · "+t("평균 ","Mean ")+Number((sum/count).toPrecision(8)):"");
      status.title=status.textContent;
    }
    table.onkeydown=e=>{
      if(e.key==="Escape"&&anchor){
        e.stopPropagation();e.preventDefault();
        anchor=end=null;
        body.querySelectorAll(".dv-selected").forEach(td=>td.classList.remove("dv-selected"));
        resetFooter();
      }
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="c"&&anchor){e.preventDefault();copy.click();}
    };
    function choose(cell,extend) {
      if(!anchor||!extend)anchor=cell;
      end=cell;
      highlight();
    }
    body.onmousedown=e=>{
      if(e.target.tagName!=="TD"||e.button!==0)return;
      e.preventDefault();
      e.target.focus({preventScroll:true});
      choose(e.target,e.shiftKey);
    };
    body.onmouseover=e=>{if(e.buttons===1&&anchor&&e.target.tagName==="TD")choose(e.target,true);};
    body.onkeydown=e=>{
      if(e.target.tagName!=="TD")return;
      let {x,y}=e.target;
      if(e.key==="ArrowRight")x++;
      else if(e.key==="ArrowLeft")x--;
      else if(e.key==="ArrowUp")y--;
      else if(e.key==="ArrowDown")y++;
      else if(!["Enter"," "].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      const cell=body.rows[y]?.cells[x+1];
      if(x>=0&&cell){cell.focus();choose(cell,e.shiftKey);}
    };
    let filtered=[];
    function refresh() {
      const q=search.value.toLocaleLowerCase(),k=field.selectedIndex-1;
      filtered=rows.map((_,i)=>i).filter(i=>!q||(k<0?rows[i]:[rows[i][k]??""]).some(v=>v.toLocaleLowerCase().includes(q)));
      if(order>=0)filtered.sort((a,b)=>{
        const x=rows[a][order]??"",y=rows[b][order]??"";
        return direction*(x.trim()&&y.trim()&&Number.isFinite(+x)&&Number.isFinite(+y)&&Math.abs(+x)<Number.MAX_SAFE_INTEGER&&Math.abs(+y)<Number.MAX_SAFE_INTEGER ? +x - +y : collator.compare(x,y));
      });
      sorters.forEach((b,i)=>b.textContent=labels[i]+(i===order?(direction>0?" ↑":" ↓"):""));
      page=0;
      paint();
    }
    const back=params.dataBack||[];
    function move(delta) {
      if(delta<0 && !page) return reload({...params,...back.at(-1),dataBack:back.slice(0,-1),lastPage:true});
      if(delta>0 && (page+1)*n>=filtered.length) return reload({
        ...params,dataOffset:offset+rows.length,dataByte:data.nextByte,lastPage:false,
        dataLine:(params.dataLine||0)+(data.chunk?data.raw.split("\n").length-1:0),
        dataEncoding:data.encoding,dataHeader:data.encoding?columns:undefined,
        dataBack:[...back,{dataOffset:offset,dataByte:params.dataByte||0,dataLine:params.dataLine||0}]
      });
      page+=delta;
      paint();
    }
    function resetFooter(){
      copy.hidden=transfer.hidden=true;
      range.hidden=false;
      status.textContent=search.value?filtered.length+t("개 일치"," matches"):"";
      status.title=status.textContent;
    }
    function paint() {
      anchor=end=null;
      resetFooter();
      body.replaceChildren();
      visible=filtered.slice(page*n,page*n+n);
      visible.forEach((idx,y)=>{
        const tr=node("tr",body);
        node("th",tr,offset+idx+1);
        labels.forEach((_,x)=>{
          const td=node("td",tr,rows[idx][x]??"");
          td.title=td.textContent;
          td.tabIndex=x||y?-1:0;
          td.x=x;td.y=y;
        });
      });
      previous.disabled=!page&&!back.length;
      next.disabled=(page+1)*n>=filtered.length&&!data.more;
      range.textContent=(visible.length?(offset+page*n+1)+"–"+(offset+page*n+visible.length):"0")+" / "+(data.total??(offset+rows.length+(data.more?"+":"")))+" · "+width+t("열"," cols");
      wrap.scrollTop=0;
    }
    search.oninput=refresh;
    refresh();
    if(params.lastPage){page=Math.max(0,Math.ceil(rows.length/n)-1);paint();}
  }
  window.wincmuxDataViewer=render;
})();
