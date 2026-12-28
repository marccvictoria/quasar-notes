---
stage: permanent
tags: [calculus, integrals]
---
To find the area under a curve, cut it into thin rectangles and add them up. With more rectangles, the sum gets closer to the integral.

$$
\int_a^b f(x)\,dx = \lim_{n \to \infty} \sum_{i=1}^{n} f(x_i)\,\Delta x
$$

```quasar-html title="Rectangles under a curve"
<script type="module">
  import { figure } from 'quasar';

  figure(({ plot, slider, print }) => {
    const n = slider('Rectangles', { min: 1, max: 60, step: 1, value: 8 });
    const f = x => x * x;
    const width = 3 / n;
    const bars = Array.from({ length: n }, (_, i) => ({ x: i * width, width, height: f((i + 0.5) * width) }));
    plot(f, { from: 0, to: 3, bars });
    print('Sum', bars.reduce((sum, bar) => sum + bar.width * bar.height, 0).toFixed(4));
    print('Integral', 9);
  });
</script>
```

The handout puts it in one line: [thin rectangles](../Library/Sample%20handout.pdf#page=1&quote=Thinner%20rectangles%20give%20a%20better%20estimate).

Next: the [[Fundamental theorem]].

```quasar-card
id: sample-riemann
q: What happens to a Riemann sum when the rectangles get thinner?
a: It gets closer to the integral, if the function is integrable.
```

```quasar-card
id: sample-midpoint
q: Which points give the better estimate for a smooth curve, left ends or midpoints?
a: Midpoints. The errors on both sides of each rectangle nearly cancel.
```
