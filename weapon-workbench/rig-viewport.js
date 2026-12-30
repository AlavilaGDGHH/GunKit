'use strict';

const rigReferenceUp = '+Y';
const rigViewAxes = {
  '+Z':[0,0,1], '-Z':[0,0,-1], '+Y':[0,1,0], '-Y':[0,-1,0], '+X':[1,0,0], '-X':[-1,0,0],
};

function rigOrbitCamera(yaw, pitch, vertical) {
  const horizontal = vertical[0] ? [0,1,0] : [1,0,0];
  const side = rigCross(horizontal,vertical);
  const horizon = rigAdd(rigScale(side,Math.cos(yaw)),rigScale(horizontal,Math.sin(yaw)));
  const front = rigAdd(rigScale(horizon,Math.cos(pitch)),rigScale(vertical,Math.sin(pitch)));
  const right = rigUnit(rigCross(vertical,front));
  const up = rigUnit(rigCross(front,right));
  return [...right,...up,...rigScale(front,-1)];
}

function createRigViewport(canvas, joints, {pick, report, selectNode, moveNodeBy, readAlignment, writeAlignment}) {
  const gl = canvas.getContext('webgl', {antialias:true, alpha:false, stencil:true, preserveDrawingBuffer:true});
  if (!gl) { report('3D preview needs WebGL. Use the polygon group list to assign nodes and export.'); return null; }
  const hasStencil=gl.getContextAttributes().stencil;
  const overlay = joints.getContext('2d');
  const derivatives=gl.getExtension('OES_standard_derivatives');
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader,source); gl.compileShader(shader);
    requireValue(gl.getShaderParameter(shader,gl.COMPILE_STATUS), 'The 3D preview shader could not start.');
    return shader;
  };
  const program = gl.createProgram();
  gl.attachShader(program,compile(gl.VERTEX_SHADER,`
    attribute vec3 position, normal;
    attribute vec2 uv;
    uniform mat3 model, camera;
    uniform vec3 offset, center, stretch;
    uniform vec3 perspective;
    uniform vec2 clipOffset;
    varying vec3 shadeNormal, eyePosition;
    varying vec2 texCoord;
    void main() {
      vec3 v = model * position + offset - center;
      eyePosition = camera * v;
      float w = perspective.x > 0.0 ? eyePosition.z + perspective.x : 1.0;
      float depth = perspective.x > 0.0 ? perspective.y*w + perspective.z : eyePosition.z*stretch.z;
      gl_Position = vec4(eyePosition.xy * stretch.xy + clipOffset*w, depth, w);
      shadeNormal = camera * model * normal;
      texCoord = uv;
    }
  `));
  gl.attachShader(program,compile(gl.FRAGMENT_SHADER,`
    ${derivatives ? '#extension GL_OES_standard_derivatives : enable' : ''}
    precision mediump float;
    varying vec3 shadeNormal, eyePosition;
    varying vec2 texCoord;
    uniform vec3 tint;
    uniform bool picking;
    uniform float opacity, glowIntensity;
    uniform vec4 maps;
    uniform sampler2D diffuseMap, normalMap, ormMap, glowMap;
    void main() {
      if (picking) { gl_FragColor = vec4(tint, opacity); return; }
      vec3 n = normalize(shadeNormal);
      if (!gl_FrontFacing) n = -n;
      vec2 uv = fract(texCoord);
      vec4 normalSample = texture2D(normalMap,uv);
      ${derivatives ? `if (maps.y > 0.5) {
        vec3 tangent = dFdx(eyePosition)*dFdy(texCoord.y)-dFdy(eyePosition)*dFdx(texCoord.y);
        tangent -= n*dot(n,tangent);
        if (length(tangent)>0.0001) {
          tangent = normalize(tangent);
          float signUV = sign(dFdx(texCoord.x)*dFdy(texCoord.y)-dFdy(texCoord.x)*dFdx(texCoord.y));
          tangent *= signUV;
          vec3 sampleNormal = normalSample.xyz*2.0-1.0;
          n = normalize(mat3(tangent, -signUV*cross(n,tangent), n)*sampleNormal);
        }
      }` : ''}
      vec3 light = normalize(vec3(-0.45,0.8,-0.55));
      float lambert = max(0.0,dot(n,light));
      if (max(max(maps.x,maps.y),max(maps.z,maps.w)) < 0.5) {
        gl_FragColor = vec4(tint*(0.43+0.57*lambert),opacity);
        return;
      }
      vec4 albedo = mix(vec4(0.65,0.65,0.65,1.0),texture2D(diffuseMap,uv), maps.x);
      vec3 base = pow(albedo.rgb,vec3(2.2));
      vec3 orm = mix(vec3(1.0,0.53,0.0),texture2D(ormMap,uv).rgb,maps.z);
      float gloss = pow(max(0.0,dot(n,normalize(light+vec3(0.0,0.0,-1.0)))),mix(75.0,5.0,orm.g));
      vec3 color = base*(0.25*orm.r+0.75*lambert)*(1.0-0.65*orm.b);
      color += gloss*mix(vec3(0.045+normalSample.a*maps.y*0.13),base,orm.b);
      color += maps.w*base*pow(texture2D(glowMap,uv).rgb,vec3(2.2))*glowIntensity;
      gl_FragColor = vec4(pow(clamp(color,0.0,1.0),vec3(1.0/2.2)),opacity);
    }
  `));
  gl.linkProgram(program);
  requireValue(gl.getProgramParameter(program,gl.LINK_STATUS), 'The 3D preview program could not start.');
  gl.useProgram(program);
  const attrs = Object.fromEntries(['position','normal','uv'].map(name => [name,gl.getAttribLocation(program,name)]));
  const unif = Object.fromEntries(['model','camera','offset','center','stretch','perspective','clipOffset','picking','tint','opacity','glowIntensity','maps','diffuseMap','normalMap','ormMap','glowMap'].map(name => [name,gl.getUniformLocation(program,name)]));
  for (const index of Object.values(attrs)) gl.enableVertexAttribArray(index);
  for (const [i,name] of ['diffuseMap','normalMap','ormMap','glowMap'].entries()) gl.uniform1i(unif[name],i);
  gl.enable(gl.DEPTH_TEST);
  let yaw = -0.42, pitch = 0.28, zoom = 1, shapes = [], nodes = [], bounds = null;
  let selected = -1, highlighted = -1, placement = rigTransform(), showNodes = true, showNodeNames = false, showReference = false;
  let referenceBuffers = [], referenceBounds = null, fixedBounds = null;
  let camera = rigIdentity, center = [0,0,0], stretch = [1,1,1];
  let perspective=[0,0,0], projection='orthographic', snapped=null, framed=null, editMode='', materialPreview=false;
  let frame = 0, pointer, viewUp = rigViewAxes['+Z'], panMode=false, pan=[0,0,0];
  let meshNodes=[], moveNode=-1, previewMaterials=[];
  const texturePreview=createMaterialPreview(gl,()=>redraw(),report);

  function resize() {
    const width = Math.max(1,Math.round(canvas.clientWidth * Math.min(devicePixelRatio,2)));
    const height = Math.max(1,Math.round(canvas.clientHeight * Math.min(devicePixelRatio,2)));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = joints.width = width;
      canvas.height = joints.height = height;
    }
    gl.viewport(0,0,width,height);
  }
  function fitReference() {
    if (!referenceBounds) {
      fixedBounds=bounds && {center:rigApply(placement,bounds.center),radius:bounds.radius*placement.s};
      return;
    }
    let { center, radius } = referenceBounds;
    if (bounds) {
      const modelCenter = rigApply(placement,bounds.center);
      const modelRadius = bounds.radius*placement.s;
      const min = center.map((v,i) => Math.min(v-radius,modelCenter[i]-modelRadius));
      const max = center.map((v,i) => Math.max(v+radius,modelCenter[i]+modelRadius));
      center = rigScale(rigAdd(min,max),0.5);
      radius = Math.hypot(...rigSub(max,min))/2;
    }
    fixedBounds = {center,radius};
  }

  function transformCamera() {
    if (snapped) {
      const front=rigViewAxes[snapped];
      const vertical=Math.abs(rigDot(front,viewUp))===1 ? (front[2] ? [0,1,0] : [0,0,1]) : viewUp;
      const right=rigUnit(rigCross(vertical,front));
      camera=[...right,...rigCross(front,right),...rigScale(front,-1)];
    } else {
      camera = rigOrbitCamera(yaw,pitch,viewUp);
    }
    const modelCenter = bounds ? rigApply(placement,bounds.center) : [0,0,0];
    const modelRadius = (bounds?.radius ?? 10)*placement.s;
    center = rigAdd(framed?.center ?? fixedBounds?.center ?? modelCenter,pan);
    const radius = Math.max(0.0001,framed?.radius ?? fixedBounds?.radius ?? modelRadius);
    const min = Math.min(canvas.width,canvas.height);
    const f = 0.85*zoom/radius;
    const depth = nodes.reduce((max,node) => Math.max(max,Math.hypot(...rigSub(node.world.p,center))),Math.max(radius,Math.hypot(...rigSub(modelCenter,center))+modelRadius));
    const distance=projection==='perspective' ? 3.3*radius : 0;
    const near=distance*0.02, far=distance+2*depth+radius;
    perspective = distance ? [distance,(far+near)/(far-near),-2*far*near/(far-near)] : [0,0,0];
    const magnification=f*(distance || 1);
    stretch = [magnification*min/canvas.width,magnification*min/canvas.height,0.9/(depth+radius)];
  }
  function project(p) {
    const clip = rigMul(camera,rigSub(p,center));
    const w=perspective[0] ? Math.max(perspective[0]*0.02,clip[2]+perspective[0]) : 1;
    return [canvas.width*(0.5+clip[0]*stretch[0]/w*0.5),canvas.height*(0.5-clip[1]*stretch[1]/w*0.5)];
  }
  function shapeOffset(index) {
    const node=nodes[meshNodes[index]];
    return node?.bind ? rigAdd(placement.p,rigSub(node.world.p,node.bind.p)) : placement.p;
  }

  function drawShape(shape) {
    gl.bindBuffer(gl.ARRAY_BUFFER,shape.vbo);
    gl.vertexAttribPointer(attrs.position,3,gl.FLOAT,false,32,0);
    gl.vertexAttribPointer(attrs.normal,3,gl.FLOAT,false,32,12);
    gl.vertexAttribPointer(attrs.uv,2,gl.FLOAT,false,32,24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,shape.ibo);
    gl.drawElements(gl.TRIANGLES,shape.count,gl.UNSIGNED_SHORT,0);
  }

  function drawOutline() {
    const shape=shapes[selected];
    gl.uniform3fv(unif.offset,shapeOffset(selected));
    gl.uniform1i(unif.picking,1);
    gl.uniform3f(unif.tint,0.88,1,0.41);
    gl.enable(gl.STENCIL_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    // Mark the selected group's visible pixels, then draw only the rim around it.
    gl.colorMask(false,false,false,false);
    gl.stencilFunc(gl.ALWAYS,1,0xff);
    gl.stencilOp(gl.KEEP,gl.KEEP,gl.REPLACE);
    drawShape(shape);
    gl.colorMask(true,true,true,true);
    gl.stencilFunc(gl.NOTEQUAL,1,0xff);
    gl.stencilOp(gl.KEEP,gl.KEEP,gl.KEEP);
    const thickness=4*Math.min(devicePixelRatio,2);
    for (let i=0;i<8;i++) {
      const angle=i*Math.PI/4;
      gl.uniform2f(unif.clipOffset,Math.cos(angle)*thickness/canvas.width,Math.sin(angle)*thickness/canvas.height);
      drawShape(shape);
    }
    gl.uniform2f(unif.clipOffset,0,0);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.STENCIL_TEST);
  }

  function unitsAt(point) {
    const depth=perspective[0] ? perspective[0]+rigDot(camera.slice(6),rigSub(point,center)) : 1;
    return 2*depth/(canvas.width*stretch[0]);
  }

  function currentMeshGizmo() {
    const origin=rigApply(placement,bounds.center);
    return rigMeshGizmo(editMode,origin,project,unitsAt(origin),Math.min(devicePixelRatio,2));
  }
  function draw(isPick) {
    resize(); transformCamera();
    if (isPick) gl.disable(gl.DITHER); else gl.enable(gl.DITHER);
    gl.clearColor(...(isPick ? [0,0,0,1] : [0.075,0.09,0.07,1]));
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT|gl.STENCIL_BUFFER_BIT);
    gl.uniformMatrix3fv(unif.model,false,rigTranspose(placement.r).map(v => v*placement.s));
    gl.uniformMatrix3fv(unif.camera,false,rigTranspose(camera));
    gl.uniform3fv(unif.center,center); gl.uniform3fv(unif.stretch,stretch);
    gl.uniform3fv(unif.perspective,perspective);
    gl.uniform1i(unif.picking,Number(isPick));
    gl.uniform1f(unif.opacity,1);
    shapes.forEach((shape,i) => {
      const code = i+1;
      const color = isPick ? [(code & 255)/255,(code >>> 8)/255,0] : i===selected ? [0.84,0.95,0.50] : shape.color.map(v => 0.25 + 0.65*v);
      gl.uniform3fv(unif.tint,color);
      gl.uniform3fv(unif.offset,shapeOffset(i));
      const material=previewMaterials[i];
      gl.uniform1f(unif.glowIntensity,material?.glowIntensity ?? 1);
      gl.uniform4fv(unif.maps,texturePreview.bind(isPick ? null : material?.files));
      drawShape(shape);
    });
    if (!isPick && materialPreview && shapes[selected] && hasStencil) drawOutline();
    if (!isPick && showReference && referenceBuffers.length) drawReference();
    if (isPick || !overlay) return;
    overlay.clearRect(0,0,joints.width,joints.height);
    if (editMode && moveNode<0 && bounds) {
      drawRigGizmo(overlay,currentMeshGizmo(),Math.min(devicePixelRatio,2));
    }
    if ((!showNodes && moveNode<0) || !nodes.length) return;
    const factor = Math.min(devicePixelRatio,2), points = nodes.map(n => project(n.world.p));
    overlay.lineWidth = factor; overlay.strokeStyle = '#a5bf7877';
    overlay.beginPath();
    nodes.forEach((n,i) => {
      if (n.parent < 0) return;
      overlay.moveTo(...points[n.parent]); overlay.lineTo(...points[i]);
    });
    overlay.stroke();
    for (const [i,p] of points.entries()) {
      overlay.fillStyle = i === highlighted ? '#f6ffbe' : '#a5bf78';
      overlay.beginPath(); overlay.arc(...p,(i===highlighted ? 5 : 2.5)*factor,0,2*Math.PI); overlay.fill();
    }
    overlay.font = `${12*factor}px system-ui`;
    overlay.lineWidth = 3*factor;
    overlay.strokeStyle = '#151811';
    const drawName = (i, color) => {
      const name = nodes[i]?.name;
      if (!name) return;
      const [x,y] = points[i];
      if (x < 0 || x > canvas.width || y < 0 || y > canvas.height) return;
      const margin = 4*factor;
      const width = Math.min(overlay.measureText(name).width, canvas.width-2*margin);
      if (width <= 0) return;
      const left = Math.max(margin, Math.min(x+8*factor, canvas.width-width-margin));
      const baseline = y>=22*factor ? y-8*factor : Math.min(y+16*factor, canvas.height-margin);
      overlay.fillStyle = color;
      overlay.strokeText(name,left,baseline,width);
      overlay.fillText(name,left,baseline,width);
    };
    if (showNodeNames) nodes.forEach((_,i) => { if (i !== highlighted) drawName(i,'#e0ebd6'); });
    drawName(highlighted,'#f6ffbe');
    if (moveNode>=0 && points[moveNode]) {
      const [x,y]=points[moveNode];
      for (const [axis,color] of [['x','#ff917e'],['y','#91e897']]) {
        overlay.save();
        overlay.translate(x,y);
        if (axis==='y') overlay.rotate(-Math.PI/2);
        overlay.scale(factor,factor);
        overlay.fillStyle=color;
        for (const side of [-1,1]) {
          overlay.fillRect(Math.min(0,side*42),-1.5,42,3);
          overlay.beginPath();
          overlay.moveTo(side*47,0);
          overlay.lineTo(side*36,-5);
          overlay.lineTo(side*36,5);
          overlay.fill();
        }
        overlay.restore();
      }
    }
  }
  function drawReference() {
    // Wireframe is in the reference's own coordinates and is excluded from picking.
    gl.uniformMatrix3fv(unif.model,false,rigIdentity);
    gl.uniform3f(unif.offset,0,0,0);
    gl.uniform1i(unif.picking,1);
    gl.uniform3f(unif.tint,0.4,0.76,1);
    gl.uniform1f(unif.opacity,0.72);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    gl.disableVertexAttribArray(attrs.normal);
    gl.disableVertexAttribArray(attrs.uv);
    gl.vertexAttrib3f(attrs.normal,0,0,1);
    for (const shape of referenceBuffers) {
      gl.bindBuffer(gl.ARRAY_BUFFER,shape.vbo);
      gl.vertexAttribPointer(attrs.position,3,gl.FLOAT,false,0,0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,shape.ibo);
      gl.drawElements(gl.LINES,shape.count,gl.UNSIGNED_SHORT,0);
    }
    gl.enableVertexAttribArray(attrs.normal);
    gl.enableVertexAttribArray(attrs.uv);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
  }

  const redraw = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame=0; draw(false); });
  };
  new ResizeObserver(redraw).observe(canvas);
  canvas.onpointerdown = (event) => {
    if ((event.button!==0 && event.button!==1) || pointer) return;
    const box=canvas.getBoundingClientRect();
    if (panMode || event.shiftKey || event.button===1) {
      event.preventDefault();
      resize(); transformCamera();
      const units=unitsAt(center);
      const right=rigScale(camera.slice(0,3),-units*canvas.width/box.width);
      const up=rigScale(camera.slice(3,6),units*canvas.height/box.height);
      pointer={pan:{right,up},x:event.clientX,y:event.clientY,drag:true};
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (editMode && moveNode<0 && bounds) {
      resize(); transformCamera();
      const ratio=[canvas.width/box.width,canvas.height/box.height];
      const point=[(event.clientX-box.left)*ratio[0],(event.clientY-box.top)*ratio[1]];
      const hit=pickRigGizmo(currentMeshGizmo(),point,Math.min(devicePixelRatio,2));
      if (hit) {
        pointer={gizmo:hit,mode:editMode,values:readAlignment(),ratio,x:event.clientX,y:event.clientY,drag:true};
        canvas.setPointerCapture(event.pointerId);
        return;
      }
    }
    if (moveNode>=0 && nodes[moveNode]) {
      resize(); transformCamera();
      const coordinates=node=>{
        const [x,y]=project(node.world.p);
        return [box.left+x*box.width/canvas.width,box.top+y*box.height/canvas.height];
      };
      const [x,y]=coordinates(nodes[moveNode]);
      const dx=Math.abs(event.clientX-x), dy=Math.abs(event.clientY-y);
      const axis=dx>=7 && dx<=49 && dy<=7 ? 0 : dy>=7 && dy<=49 && dx<=7 ? 1 : -1;
      if (axis>=0) {
        const direction=camera.slice(3*axis,3*axis+3);
        const scale=unitsAt(nodes[moveNode].world.p)*(axis===0 ? canvas.width/box.width : -canvas.height/box.height);
        pointer={ axis, direction, scale, node:moveNode, x:event.clientX,y:event.clientY,drag:true };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      let closest=-1, distance=9;
      nodes.slice(1).forEach((node,index)=>{
        const [nx,ny]=coordinates(node), d=Math.hypot(event.clientX-nx,event.clientY-ny);
        if (d<distance) { closest=index+1;distance=d; }
      });
      if (closest>=0) { selectNode(closest); return; }
    }
    pointer = { x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,drag:false };
    canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove = (event) => {
    if (!pointer) return;
    if (pointer.pan) {
      const {right,up}=pointer.pan;
      pan=rigAdd(pan,rigAdd(rigScale(right,event.clientX-pointer.x),rigScale(up,event.clientY-pointer.y)));
      pointer.x=event.clientX; pointer.y=event.clientY;
      redraw();
      return;
    }
    if (pointer.gizmo) {
      const {axis,direction,sensitivity}=pointer.gizmo;
      const values=pointer.values.slice();
      const pixels=rigDot([(event.clientX-pointer.x)*pointer.ratio[0],(event.clientY-pointer.y)*pointer.ratio[1]],direction);
      const change=pixels*sensitivity;
      if (pointer.mode==='scale') values[0]=Math.max(0.000001,Math.min(1000000,values[0]*Math.exp(change)));
      if (pointer.mode==='move') values[1+axis]=Math.max(-1e8,Math.min(1e8,values[1+axis]+change));
      if (pointer.mode==='rotate') values[4+axis]=(values[4+axis]+change)%360;
      const field=pointer.mode==='scale' ? 0 : (pointer.mode==='move' ? 1 : 4)+axis;
      writeAlignment(field,values[field]);
      return;
    }
    if (pointer.node!==undefined) {
      const pixels=pointer.axis===0 ? event.clientX-pointer.x : event.clientY-pointer.y;
      pointer.x=event.clientX; pointer.y=event.clientY;
      if (pixels) moveNodeBy(pointer.node,rigScale(pointer.direction,pixels*pointer.scale));
      return;
    }
    pointer.drag ||= Math.hypot(event.clientX-pointer.startX,event.clientY-pointer.startY) > 4;
    if (pointer.drag) {
      if (snapped) {
        const front=rigViewAxes[snapped];
        const horizontal=viewUp[0] ? [0,1,0] : [1,0,0];
        yaw=Math.atan2(rigDot(front,horizontal),rigDot(front,rigCross(horizontal,viewUp)));
        pitch=Math.asin(rigDot(front,viewUp));
        snapped=null;
      }
      yaw -= (event.clientX-pointer.x)*0.008;
      pitch = Math.min(1.54,Math.max(-1.54,pitch+(event.clientY-pointer.y)*0.008));
      redraw();
    }
    pointer.x=event.clientX; pointer.y=event.clientY;
  };
  canvas.onpointerup = (event) => {
    const click = pointer && !pointer.drag;
    pointer=undefined;
    if (!click || !shapes.length) return;
    draw(true);
    const box = canvas.getBoundingClientRect();
    const x = Math.floor((event.clientX-box.left)*canvas.width/box.width);
    const y = canvas.height-1-Math.floor((event.clientY-box.top)*canvas.height/box.height);
    const rgba = new Uint8Array(4);
    if (x >= 0 && x < canvas.width && y >= 0 && y < canvas.height) gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    const id = rgba[0]+256*rgba[1]-1;
    if (id >= 0 && id < shapes.length) pick(id);
    redraw();
  };
  canvas.onpointercancel = canvas.onlostpointercapture = () => { pointer=undefined; };
  canvas.addEventListener('wheel',(event) => {
    event.preventDefault(); zoom = Math.min(20,Math.max(0.15,zoom*Math.exp(-event.deltaY*0.001))); redraw();
  }, {passive:false});
  canvas.addEventListener('webglcontextlost',(event) => { event.preventDefault(); report('The preview lost its WebGL context. Reopen the editor to restore the viewport.'); });
  function resetView() {
    // A level side view makes the reference silhouette useful for alignment.
    yaw=referenceBounds ? 0 : -0.42;
    pitch=referenceBounds ? 0 : 0.28;
    zoom=1;
    framed=null;
    snapped=null;
    pan=[0,0,0];
    fitReference();
    redraw();
  }

  return {
    model(meshes) {
      for (const shape of shapes) { gl.deleteBuffer(shape.vbo); gl.deleteBuffer(shape.ibo); }
      const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
      shapes = meshes.map(mesh => {
        const vbo = gl.createBuffer(), ibo = gl.createBuffer();
        const data = new Float32Array(mesh.vertices.length*8);
        const low=[Infinity,Infinity,Infinity], high=[-Infinity,-Infinity,-Infinity];
        mesh.vertices.forEach(({p,n,uv},i) => {
          data.set(p,i*8); data.set(n,i*8+3); data.set(uv,i*8+6);
          for (let j=0; j<3; j++) { low[j]=Math.min(low[j],p[j]); high[j]=Math.max(high[j],p[j]); }
        });
        for (let j=0;j<3;j++) { min[j]=Math.min(min[j],low[j]); max[j]=Math.max(max[j],high[j]); }
        gl.bindBuffer(gl.ARRAY_BUFFER,vbo); gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(mesh.indices),gl.STATIC_DRAW);
        return {vbo,ibo,count:mesh.indices.length,color:mesh.color,center:rigScale(rigAdd(low,high),0.5),radius:Math.hypot(...rigSub(high,low))/2};
      });
      bounds = meshes.length ? {center:rigScale(rigAdd(min,max),0.5),radius:Math.hypot(...rigSub(max,min))/2} : null;
      framed=null;
      fitReference(); zoom=1; redraw();
    },
    reference(scene, keepView=false) {
      for (const shape of referenceBuffers) { gl.deleteBuffer(shape.vbo); gl.deleteBuffer(shape.ibo); }
      referenceBuffers=[];
      referenceBounds=null;
      if (scene) {
        const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
        const include=(x,y,z)=>{
          min[0]=Math.min(min[0],x); min[1]=Math.min(min[1],y); min[2]=Math.min(min[2],z);
          max[0]=Math.max(max[0],x); max[1]=Math.max(max[1],y); max[2]=Math.max(max[2],z);
        };
        for (const node of scene.nodes) include(...node.world.p);
        referenceBuffers=scene.wireframes.map(({positions,indices})=>{
          for (let i=0;i<positions.length;i+=3) include(positions[i],positions[i+1],positions[i+2]);
          const vbo=gl.createBuffer(),ibo=gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER,vbo); gl.bufferData(gl.ARRAY_BUFFER,positions,gl.STATIC_DRAW);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
          return {vbo,ibo,count:indices.length};
        });
        referenceBounds={center:rigScale(rigAdd(min,max),0.5),radius:Math.max(0.0001,Math.hypot(...rigSub(max,min))/2)};
      }
      if (keepView) redraw();
      else {
        viewUp=rigViewAxes[scene ? rigReferenceUp : '+Z'];
        resetView();
      }
    },
    setViewUp(axis) { viewUp=rigViewAxes[axis] ?? rigViewAxes['+Z']; resetView(); },
    setProjection(value) { projection=value; redraw(); },
    snap(axis) { snapped=axis; redraw(); },
    setPanMode(value) { panMode=value; },
    setEditMode(value) { editMode=value; redraw(); },
    frameSelected() {
      const group=shapes[selected], node=nodes[moveNode>=0 ? moveNode : highlighted];
      if (moveNode<0 && group) {
        framed={center:rigAdd(rigApply({...placement,p:[0,0,0]},group.center),shapeOffset(selected)),
          radius:Math.max(0.0001,group.radius*placement.s)};
      } else if (node) {
        framed={center:node.world.p,radius:Math.max(0.0001,(fixedBounds?.radius ?? 10)*0.17)};
      } else {
        return;
      }
      zoom=1;
      pan=[0,0,0];
      redraw();
    },
    update(state) {
      ({nodes,placement,selected,highlighted,showNodes,showNodeNames,showReference,moveNode}=state);
      materialPreview=Boolean(state.materials);
      meshNodes=state.meshes.map(mesh=>mesh.node);
      previewMaterials=state.materials ? state.meshes.map(mesh=>{
        const material=mesh.hasUV ? state.materials.get(mesh.materialId) : null;
        return {files:rigMaterialFiles(material),glowIntensity:material?.nifSlots.glowIntensity};
      }) : [];
      texturePreview.prepare(previewMaterials.map(material=>material.files));
      redraw();
    },
    reset:resetView,
  };
}
