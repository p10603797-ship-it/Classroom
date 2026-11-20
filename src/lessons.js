// Today's lesson plan: a handful of problems for the teacher to put on the
// board, each with the answer (teachers get the answer key).
//
// Problems are generated fresh each lesson. `write` is what goes on the
// board, `answer` is the key, `topic` labels the card.

const rand = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (list) => list[rand(0, list.length - 1)];
const gcd = (a, b) => (b === 0 ? Math.abs(a) : gcd(b, a % b));

function fraction(n, d) {
  const g = gcd(n, d);
  n /= g;
  d /= g;
  return d === 1 ? `${n}` : `${n}/${d}`;
}

const GENERATORS = [
  // Times tables
  () => {
    const a = rand(6, 12);
    const b = rand(6, 12);
    return { topic: 'Multiplication', write: `${a} × ${b} = ?`, answer: `${a * b}` };
  },
  // Column addition / subtraction
  () => {
    const a = rand(120, 890);
    const b = rand(110, 780);
    if (Math.random() < 0.5) return { topic: 'Addition', write: `${a} + ${b} = ?`, answer: `${a + b}` };
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    return { topic: 'Subtraction', write: `${hi} − ${lo} = ?`, answer: `${hi - lo}` };
  },
  // Division with a whole-number answer
  () => {
    const b = rand(3, 12);
    const q = rand(4, 15);
    return { topic: 'Division', write: `${b * q} ÷ ${b} = ?`, answer: `${q}` };
  },
  // Order of operations
  () => {
    const a = rand(2, 9);
    const b = rand(2, 9);
    const c = rand(2, 6);
    return pick([
      { topic: 'Order of operations', write: `${a} + ${b} × ${c} = ?`, answer: `${a + b * c}` },
      { topic: 'Order of operations', write: `(${a} + ${b}) × ${c} = ?`, answer: `${(a + b) * c}` },
      { topic: 'Order of operations', write: `${a * c} − ${b} × ${c} + ${b * c} = ?`, answer: `${a * c}` },
    ]);
  },
  // Adding fractions
  () => {
    const d1 = pick([2, 3, 4, 5, 6]);
    let d2 = pick([2, 3, 4, 6, 8]);
    if (d2 === d1) d2 = d1 === 2 ? 3 : 2;
    const n1 = rand(1, d1 - 1);
    const n2 = rand(1, d2 - 1);
    return {
      topic: 'Fractions',
      write: `${n1}/${d1} + ${n2}/${d2} = ?`,
      answer: fraction(n1 * d2 + n2 * d1, d1 * d2),
    };
  },
  // Percentages
  () => {
    const p = pick([10, 20, 25, 30, 40, 50, 75]);
    const base = pick([40, 60, 80, 120, 160, 200, 240]);
    return { topic: 'Percentages', write: `${p}% of ${base} = ?`, answer: `${(p * base) / 100}` };
  },
  // One-step and two-step equations
  () => {
    const x = rand(2, 12);
    const a = rand(2, 9);
    const b = rand(1, 15);
    return pick([
      { topic: 'Algebra', write: `${a}x + ${b} = ${a * x + b}`, answer: `x = ${x}` },
      { topic: 'Algebra', write: `${a}x − ${b} = ${a * x - b}`, answer: `x = ${x}` },
      { topic: 'Algebra', write: `x/${a} + ${b} = ${x + b}`, answer: `x = ${a * x}` },
    ]);
  },
  // Squares and roots
  () => {
    const n = rand(4, 15);
    return pick([
      { topic: 'Powers', write: `${n}² = ?`, answer: `${n * n}` },
      { topic: 'Roots', write: `√${n * n} = ?`, answer: `${n}` },
    ]);
  },
  // Area
  () => {
    const w = rand(3, 12);
    const h = rand(3, 12);
    return pick([
      { topic: 'Area', write: `Rectangle ${w} cm × ${h} cm. Area?`, answer: `${w * h} cm²` },
      { topic: 'Area', write: `Triangle: base ${w * 2} cm, height ${h} cm. Area?`, answer: `${w * h} cm²` },
    ]);
  },
  // Angles in a triangle
  () => {
    const a = rand(30, 80);
    const b = rand(30, 170 - a - 20);
    return { topic: 'Angles', write: `Triangle angles ${a}° and ${b}°. Third angle?`, answer: `${180 - a - b}°` };
  },
  // Pythagoras with whole-number sides
  () => {
    const [a, b, c] = pick([
      [3, 4, 5],
      [6, 8, 10],
      [5, 12, 13],
      [8, 15, 17],
      [9, 12, 15],
    ]);
    return { topic: 'Pythagoras', write: `Right triangle, legs ${a} and ${b}. Hypotenuse?`, answer: `${c}` };
  },
  // Number patterns
  () => {
    const start = rand(1, 9);
    const step = rand(2, 9);
    if (Math.random() < 0.5) {
      const seq = [0, 1, 2, 3].map((i) => start + step * i);
      return { topic: 'Patterns', write: `${seq.join(', ')}, ?`, answer: `${start + step * 4}` };
    }
    const ratio = pick([2, 3]);
    const seq = [0, 1, 2, 3].map((i) => start * ratio ** i);
    return { topic: 'Patterns', write: `${seq.join(', ')}, ?`, answer: `${start * ratio ** 4}` };
  },
];

export const LESSON_LENGTH = 5;

// Builds a lesson: LESSON_LENGTH problems, each from a different topic.
export function makeLesson() {
  const pool = [...GENERATORS];
  const problems = [];
  while (problems.length < LESSON_LENGTH && pool.length) {
    const [generator] = pool.splice(rand(0, pool.length - 1), 1);
    problems.push(generator());
  }
  return problems;
}
