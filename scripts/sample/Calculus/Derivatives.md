---
stage: permanent
tags: [calculus]
---
The derivative is how fast a function changes at one point. It's a limit of slopes, see [[Limits]].

$$
f'(x) = \lim_{h \to 0} \frac{f(x+h) - f(x)}{h}
$$

| Function | Derivative |
|---|---|
| $x^n$ | $n x^{n-1}$ |
| $e^x$ | $e^x$ |
| $\sin x$ | $\cos x$ |
| $\ln x$ | $1/x$ |

Drag the slider to bring the two points together. The slope between them settles at 1, the derivative of $x^2/2$ at 1.

```quasar-html title="Slope between two points"
<script type="module">
  import { figure } from 'quasar';

  figure(({ plot, slider, print }) => {
    const h = slider('h', { min: 0.01, max: 2, step: 0.01, value: 1.5 });
    const f = x => x * x / 2;
    const slope = (f(1 + h) - f(1)) / h;
    plot(f, { from: -1, to: 4, dots: [[1, f(1)], [1 + h, f(1 + h)]] });
    print('Slope', slope.toFixed(3));
  });
</script>
```

[[Gradient descent]] is built on this, and so is the [[Chain rule]].

```quasar-card
id: sample-derivative
q: Write the derivative of $f$ at $x$ as a limit.
a: $$\lim_{h \to 0} \frac{f(x+h) - f(x)}{h}$$
```

```quasar-card
id: sample-power
q: What is the derivative of $x^n$?
a: $n x^{n-1}$
```
