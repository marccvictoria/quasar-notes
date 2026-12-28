---
stage: literature
---
Find the line that makes the squared distances to the points as small as possible. There is a formula for it, but [[Gradient descent]] gets there too.

```quasar-html title="Best line through the points" height="380"
<div id="chart"></div>
<script type="module">
  import * as d3 from 'd3';

  const points = [[1, 2.1], [2, 2.9], [3, 4.2], [4, 4.4], [5, 5.8], [6, 6.1], [7, 7.7], [8, 8.1]];
  const [mx, my] = [0, 1].map(i => d3.mean(points, p => p[i]));
  const slope = d3.sum(points, p => (p[0] - mx) * (p[1] - my)) / d3.sum(points, p => (p[0] - mx) ** 2);
  const start = my - slope * mx;

  const [width, height] = [600, 300];
  const x = d3.scaleLinear([0, 9], [40, width - 10]);
  const y = d3.scaleLinear([0, 10], [height - 30, 10]);
  const svg = d3.select('#chart').append('svg').attr('viewBox', `0 0 ${width} ${height}`)
    .attr('role', 'img').attr('aria-label', 'Eight points and the line closest to them');
  svg.append('g').attr('transform', `translate(0 ${height - 30})`).call(d3.axisBottom(x));
  svg.append('g').attr('transform', 'translate(40 0)').call(d3.axisLeft(y).ticks(5));
  svg.append('line').attr('x1', x(0)).attr('y1', y(start)).attr('x2', x(9)).attr('y2', y(start + 9 * slope))
    .attr('stroke', 'var(--accent)').attr('stroke-width', 2.5);
  svg.selectAll('circle').data(points).join('circle')
    .attr('cx', p => x(p[0])).attr('cy', p => y(p[1])).attr('r', 5).attr('fill', 'var(--ink)');
</script>
```

```quasar-card
id: sample-squares
q: What does linear regression make as small as possible?
a: The sum of the squared vertical distances between the points and the line.
```
