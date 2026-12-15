export function depositCloud(ctx, x, y, radius, opacity) {
  const cloud = ctx.createRadialGradient(x, y, radius * 0.09, x, y, radius);
  cloud.addColorStop(0, `rgba(255,255,255,${opacity})`);
  cloud.addColorStop(0.48, `rgba(255,255,255,${opacity * 0.63})`);
  cloud.addColorStop(0.80, `rgba(255,255,255,${opacity * 0.19})`);
  cloud.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = cloud;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function coalesceBeads(seeds, width) {
  // Bin centers so a growing drop only needs to search nearby cells.
  const cellSize = 8;
  const columns = Math.ceil(width / cellSize);
  const cells = new Map();
  let largest = 0;

  function takeContact(drop) {
    const reach = drop.radius + largest;
    const left = Math.max(0, Math.floor((drop.x - reach) / cellSize));
    const right = Math.min(columns - 1, Math.floor((drop.x + reach) / cellSize));
    const bottom = Math.floor((drop.y + reach) / cellSize);
    for (let row = Math.floor((drop.y - reach) / cellSize); row <= bottom; row++) {
      for (let col = left; col <= right; col++) {
        const cell = cells.get(row * columns + col);
        if (!cell) continue;
        for (const other of cell) {
          const distanceSquared = (drop.x - other.x) ** 2 + (drop.y - other.y) ** 2;
          if (distanceSquared <= (drop.radius + other.radius) ** 2) {
            cell.delete(other);
            return other;
          }
        }
      }
    }
  }

  for (const drop of seeds) {
    // At a fixed contact angle, spherical-cap volume is proportional to r³.
    // Recheck after each merge: both the center and the contact radius change.
    let other;
    while ((other = takeContact(drop))) {
      const added = other.radius ** 3;
      const volume = drop.radius ** 3 + added;
      drop.x += (other.x - drop.x) * added / volume;
      drop.y += (other.y - drop.y) * added / volume;
      drop.radius = Math.cbrt(volume);
    }
    largest = Math.max(largest, drop.radius);
    const key = Math.floor(drop.y / cellSize) * columns + Math.floor(drop.x / cellSize);
    if (!cells.has(key)) cells.set(key, new Set());
    cells.get(key).add(drop);
  }
  return Array.from(cells.values()).flatMap(cell => Array.from(cell));
}

function traceWaterBead(ctx, random, trail) {
  // A pinned tip can pull to either side while the lower lobe collects water.
  const bend = (random() - 0.5) * 1.6;
  const neck = 0.28 + random() * 0.65 - trail * 0.17;
  const foot = (random() - 0.5) * 0.95;
  const edge = [
    [bend, -1 - trail],
    [bend * 0.7 + neck, -0.82 - trail * 0.35],
    [0.34 + random() * 0.8, -0.36],
    [0.74 + random() * 0.56, 0.14 + random() * 0.39],
    [0.28 + random() * 0.67, 0.68 + random() * 0.33],
    [foot, 0.9 + random() * 0.33],
    [-0.4 - random() * 0.74, 0.54 + random() * 0.46],
    [-0.52 - random() * 0.77, 0.12],
    [-0.28 - random() * 0.77, -0.33 - random() * 0.27],
    [bend * 0.7 - neck, -0.78 - trail * 0.45]
  ];

  // Keep even the tapered tips inside the disk used for contact detection.
  for (const point of edge) {
    const length = Math.max(1, Math.hypot(point[0], point[1]));
    point[0] /= length;
    point[1] /= length;
  }
  ctx.beginPath();
  const last = edge[edge.length - 1];
  ctx.moveTo((last[0] + edge[0][0]) / 2, (last[1] + edge[0][1]) / 2);
  for (let i = 0; i < edge.length; i++) {
    const [x, y] = edge[i];
    const [nextX, nextY] = edge[(i + 1) % edge.length];
    ctx.quadraticCurveTo(x, y, (x + nextX) / 2, (y + nextY) / 2);
  }
  ctx.closePath();
}

export function makeWaterBeads(width, height, random = Math.random) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  // Limit local density while keeping positions random within each patch.
  const columns = Math.max(1, Math.round(width / 48));
  const rows = Math.max(1, Math.round(height / 48));
  const patchWidth = width / columns;
  const patchHeight = height / rows;
  const average = 7280 * patchWidth * patchHeight / (960 * 640);
  const radiusScale = Math.cbrt(2);
  const seeds = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const moisture = random();
      const count = Math.round(average * (0.82 + 0.36 * moisture));
      const centerX = (col + 0.5) * patchWidth;
      const centerY = (row + 0.5) * patchHeight;
      depositCloud(ctx, centerX, centerY, patchWidth * 1.65, 0.018 * moisture);

      for (let i = 0; i < count; i++) {
        const x = (col + random()) * patchWidth;
        const y = (row + random()) * patchHeight;
        const size = random();
        const radius = radiusScale * (0.65 + size ** 2 * 1.1 + size ** 12 * 0.93 + size ** 54 * 1.85);
        seeds.push({ x, y, radius });
      }
    }
  }

  for (const { x, y, radius } of coalesceBeads(seeds, width)) {
    const trail = random() ** 2 * Math.min(1, radius / 3);
    const lean = 0.77 + (random() - random()) * 1.2 - trail * 0.55;
    const light = (0.58 + random() * 0.42) * (1 - 0.32 * y / height);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(lean);
    ctx.scale(radius * (0.78 + random() * 0.22 - trail * 0.37), radius);
    if (radius < 1.55) {
      // At this scale a single light-to-shadow transition survives downsampling.
      const dew = ctx.createLinearGradient(-0.4, -0.82, 0.4, 0.85);
      dew.addColorStop(0, 'rgba(10,17,22,0.54)');
      dew.addColorStop(0.38, 'rgba(20,25,28,0.09)');
      dew.addColorStop(0.69, `rgba(255,253,241,${light})`);
      dew.addColorStop(1, 'rgba(240,247,246,0.2)');
      ctx.beginPath();
      ctx.ellipse(0, 0, 0.75 + random() * 0.25, 1, 0, 0, Math.PI * 2);
      ctx.fillStyle = dew;
      ctx.fill();
      ctx.restore();
      continue;
    }
    traceWaterBead(ctx, random, trail);

    // A dark rim and a narrow caustic frame the nearly clear water.
    const body = ctx.createLinearGradient(-0.45, -0.8, 0.45, 0.84);
    body.addColorStop(0, `rgba(12,18,20,${0.72 - trail * 0.26})`);
    body.addColorStop(0.34, 'rgba(18,24,26,0.44)');
    body.addColorStop(0.61, 'rgba(18,24,26,0.05)');
    body.addColorStop(1, 'rgba(16,23,25,0.58)');
    ctx.fillStyle = body;
    ctx.fill();

    const glintX = random() * 0.85 - 0.24;
    const glintY = 0.43 + random() * 0.42;
    const caustic = ctx.createRadialGradient(glintX, glintY, 0, glintX, glintY, 0.77);
    caustic.addColorStop(0, `rgba(255,251,227,${light})`);
    caustic.addColorStop(0.38, `rgba(250,251,239,${light * 0.8})`);
    caustic.addColorStop(1, 'rgba(250,251,239,0)');
    ctx.fillStyle = caustic;
    ctx.fill();

    if (random() < 0.76) {
      // Limit the reflected light to a short section of the uneven rim.
      ctx.clip();
      ctx.lineWidth = 0.52;
      ctx.setLineDash([0.37 + random() * 0.78, 16]);
      ctx.lineDashOffset = -random() * 1.6;
      ctx.strokeStyle = `rgba(255,255,248,${light})`;
      ctx.stroke();
    }
    ctx.restore();
  }
  return canvas;
}
