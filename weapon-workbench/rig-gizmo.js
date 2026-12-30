'use strict';

const rigGizmoAxes=[[1,0,0],[0,1,0],[0,0,1]];
const rigGizmoColors=['#ff8d82','#a6ed88','#80c7ff','#fff0b0'];

function rigMeshGizmo(mode, origin, project, unitsPerPixel, factor) {
  const center=project(origin);
  if (!center.every(Number.isFinite) || !Number.isFinite(unitsPerPixel) || unitsPerPixel<=0) return [];
  if (mode==='scale') {
    return [{axis:3,points:[center,[center[0]+38*factor,center[1]-38*factor]],sensitivity:1/(80*factor)}];
  }
  return rigGizmoAxes.flatMap((axis,i)=>{
    if (mode==='move') {
      const step=unitsPerPixel*4*factor;
      const screen=rigSub(project(rigAdd(origin,rigScale(axis,step))),center);
      const length=Math.hypot(...screen);
      if (length<factor*0.4) return [];
      const direction=rigScale(screen,1/length);
      return [{axis:i,points:[rigAdd(center,rigScale(direction,9*factor)),rigAdd(center,rigScale(direction,54*factor))],
        sensitivity:step/length}];
    }
    const radius=(40+i*5)*factor*unitsPerPixel;
    const u=rigGizmoAxes[(i+1)%3], v=rigGizmoAxes[(i+2)%3];
    const points=Array.from({length:65},(_,segment)=>{
      const a=segment*Math.PI/32;
      const ring=rigAdd(rigScale(u,Math.cos(a)),rigScale(v,Math.sin(a)));
      return project(rigAdd(origin,rigScale(ring,radius)));
    });
    return [{axis:i,points,sensitivity:1.15/factor}];
  });
}

function drawRigGizmo(context, handles, factor) {
  context.save();
  for (const {axis,points} of handles) {
    const end=points.at(-1);
    context.strokeStyle='#11170f';
    context.lineWidth=5*factor;
    context.beginPath();
    points.forEach((point,i)=>i ? context.lineTo(...point) : context.moveTo(...point));
    context.stroke();
    context.strokeStyle=context.fillStyle=rigGizmoColors[axis];
    context.lineWidth=2*factor;
    context.stroke();
    if (points.length===2) {
      context.fillRect(end[0]-3*factor,end[1]-3*factor,6*factor,6*factor);
    }
    const label=points.length===2 ? end : points.reduce((top,p)=>p[1]<top[1] ? p : top);
    context.font=`bold ${12*factor}px system-ui`;
    context.lineWidth=3*factor;
    context.strokeStyle='#11170f';
    context.strokeText('XYZS'[axis],label[0]+5*factor,label[1]-4*factor);
    context.fillText('XYZS'[axis],label[0]+5*factor,label[1]-4*factor);
  }
  context.restore();
}

function pickRigGizmo(handles, point, factor) {
  let distance=7*factor, hit=null;
  for (const {axis,points,sensitivity} of handles) {
    for (let i=1;i<points.length;i++) {
      const a=points[i-1], delta=rigSub(points[i],a);
      const length=Math.hypot(...delta);
      if (length<1e-4) continue;
      const direction=rigScale(delta,1/length);
      const along=Math.max(0,Math.min(length,rigDot(rigSub(point,a),direction)));
      const d=Math.hypot(...rigSub(point,rigAdd(a,rigScale(direction,along))));
      if (d>=distance) continue;
      distance=d;
      hit={axis,direction,sensitivity};
    }
  }
  return hit;
}

function bindRigViewportTools(container, viewport, onMode) {
  const projection=container.querySelector('[data-rig-projection]');
  projection.onchange=()=>viewport?.setProjection(projection.value);
  container.querySelector('[data-rig-axis]').onchange=event=>{
    if (event.target.value) viewport?.snap(event.target.value);
    // Return to the prompt so the same axis can be snapped again after orbiting.
    event.target.value='';
  };
  container.querySelector('[data-rig-frame]').onclick=()=>viewport?.frameSelected();
  const pan=container.querySelector('[data-rig-pan]');
  pan.onclick=()=>{
    const enabled=pan.getAttribute('aria-pressed')!=='true';
    pan.setAttribute('aria-pressed',String(enabled));
    viewport?.setPanMode(enabled);
  };
  const modes=[...container.querySelectorAll('[data-rig-mode]')];
  const setMode=mode=>{
    modes.forEach(item=>item.setAttribute('aria-pressed',String(item.dataset.rigMode===mode)));
    viewport?.setEditMode(mode);
  };
  for (const button of modes) button.onclick=()=>{
    const enable=button.getAttribute('aria-pressed')!=='true';
    setMode(enable ? button.dataset.rigMode : '');
    if (enable) onMode?.();
  };
  return ()=>setMode('');
}
