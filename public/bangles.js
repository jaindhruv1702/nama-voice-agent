// Draws the two gold bangles around the button. The outer one shakes with Munim's voice, the inner one with yours.

// How loud a sound is right now, from 0 (silent) to 1.
export function loudness(meter) {
  if (!meter) return 0;
  const wave = new Float32Array(meter.fftSize);
  meter.getFloatTimeDomainData(wave);
  const average = Math.sqrt(wave.reduce((sum, s) => sum + s * s, 0) / wave.length);
  return Math.min(1, average * 5);
}

// levels() returns { you, munim, busy } and is asked before every frame.
export function drawBangles(canvas, levels) {
  const pen = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let you = 0, munim = 0, turn = 0;

  // One bangle: a circle whose edge moves in and out as the voice gets louder.
  function bangle(radius, width, level, time, waves) {
    const c = canvas.width / 2;
    const shape = new Path2D();
    for (let i = 0; i <= 240; i++) {
      const a = (i / 240) * Math.PI * 2;
      const move = Math.sin(a * waves + time * 5) * 0.6 + Math.sin(a * (waves + 3) - time * 7) * 0.4;
      const r = radius + move * level * c * 0.07;
      shape.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r);
    }
    shape.closePath();

    const gold = pen.createConicGradient(turn, c, c);
    const shades = ['#fff3b8', '#e9b53a', '#8a5200', '#f6cf62', '#fffbe0', '#d3962a', '#7b4600', '#f0c24b', '#fff3b8'];
    shades.forEach((shade, i) => gold.addColorStop(i / (shades.length - 1), shade));

    pen.save(); // the shadow it drops on the paper
    pen.shadowColor = 'rgba(70, 0, 30, .6)';
    pen.shadowBlur = width;
    pen.shadowOffsetX = pen.shadowOffsetY = width * 0.55;
    pen.lineWidth = width;
    pen.strokeStyle = '#6b3c00';
    pen.stroke(shape);
    pen.restore();

    pen.lineWidth = width * 0.9;
    pen.strokeStyle = gold;
    pen.stroke(shape);
    pen.lineCap = 'round'; // small beads cut into the gold
    pen.setLineDash([0, width * 0.62]);
    pen.lineWidth = width * 0.32;
    pen.strokeStyle = 'rgba(95, 50, 0, .55)';
    pen.stroke(shape);
    pen.setLineDash([]);
  }

  function frame(ms) {
    const size = Math.round(canvas.clientWidth * devicePixelRatio);
    if (canvas.width !== size) canvas.width = canvas.height = size;
    const now = levels();
    you += (now.you - you) * 0.25; // move a quarter of the way each frame, so it looks smooth
    munim += (now.munim - munim) * 0.25;
    if (!still) turn += now.busy ? 0.09 : 0.004;
    pen.clearRect(0, 0, size, size);
    const time = still ? 0 : ms / 1000;
    bangle(size * 0.425, size * 0.05, munim, time, 6);
    bangle(size * 0.35, size * 0.034, you, time, 9);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
