// SPDX-License-Identifier: Apache-2.0
import {createReferenceComparator} from "@standrig/runtime";

/** Compare registered transparent preview frames locally without altering the pose. */
export function referenceComparison(canvas:HTMLCanvasElement,after:HTMLElement){
  const panel=document.createElement("details");
  panel.className="reference-comparison";
  panel.innerHTML=`<summary>参照画像と比較</summary>
    <p>同じ構図の透過PNGを選ぶか、現在の表示を基準にします。比較はこのブラウザ内で行います。</p>
    <div class="motion-controls">
      <label>参照PNG <input type="file" accept="image/png"></label>
      <button type="button" data-capture>現在の表示を基準にする</button>
      <button type="button" data-compare disabled>比較する</button>
      <button type="button" data-clear disabled>解除</button>
      <p role="status" aria-live="polite"></p>
    </div>`;
  after.after(panel);
  const input=panel.querySelector("input")!,result=panel.querySelector<HTMLElement>('[role="status"]')!;
  const compare=panel.querySelector<HTMLButtonElement>("[data-compare]")!;
  const clear=panel.querySelector<HTMLButtonElement>("[data-clear]")!;
  const capture=panel.querySelector<HTMLButtonElement>("[data-capture]")!;
  let comparator:ReturnType<typeof createReferenceComparator>|undefined,revision=0;
  const read=(c:HTMLCanvasElement)=>c.getContext("2d")!.getImageData(0,0,c.width,c.height);
  const reset=()=>{
    revision++;
    comparator?.dispose();comparator=undefined;
    input.value="";result.textContent="";
    compare.disabled=clear.disabled=true;
  };
  const set=(image:ImageData,name:string)=>{
    if(image.width!==canvas.width || image.height!==canvas.height)
      throw Error("表示と同じ "+canvas.width+" × "+canvas.height+" px の画像を選んでください。");
    comparator?.dispose();
    comparator=createReferenceComparator(image);
    compare.disabled=clear.disabled=false;
    result.textContent=name+"（"+canvas.width+" × "+canvas.height+" px）を基準にしました。";
  };
  input.onchange=async()=>{
    const file=input.files?.[0];
    if(!file)return;
    reset();const token=revision;
    try{
      const bytes=new DataView(await file.slice(0,24).arrayBuffer());
      if(bytes.byteLength!==24 || bytes.getUint32(0)!==0x89504e47 ||
        bytes.getUint32(16)!==canvas.width || bytes.getUint32(20)!==canvas.height)
        throw Error("表示と同じ "+canvas.width+" × "+canvas.height+" px のPNGを選んでください。");
      const image=await createImageBitmap(file);
      try{
        if(token!==revision)return;
        const layer=document.createElement("canvas");
        layer.width=image.width;layer.height=image.height;
        layer.getContext("2d")!.drawImage(image,0,0);
        set(read(layer),file.name);
      }finally{image.close();}
    }catch(e){if(token===revision)result.textContent=e instanceof Error?e.message:"PNGを開けません。";}
  };
  capture.onclick=()=>{reset();set(read(canvas),"現在の表示");};
  clear.onclick=reset;
  compare.onclick=()=>{
    if(!comparator)return;
    try{
      const m=comparator.compare(read(canvas));
      result.textContent="輪郭の一致率 "+(100*m.silhouetteIoU).toFixed(1)+"%　平均画素差 "+
        m.meanError.toFixed(2)+" / 255　透明度の平均差 "+m.alphaError.toFixed(2)+" / 255　"+
        (m.backend==="webgl2"?"WebGL 2":"CPU");
    }catch{
      reset();result.textContent="表示サイズが変わりました。基準画像を設定し直してください。";
    }
  };
  return reset;
}
