let l=null;self.onmessage=({data:e})=>{clearTimeout(l),l=e?.type==="set"?setTimeout(()=>self.postMessage(0),e.delay):null};
