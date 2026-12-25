//! 외부 프로그램을 쓰지 않는 line 단위 unified diff (Myers).

/// 이보다 많이 달라진 구간은 최소 diff를 찾지 않고 통째로 교체한 것으로 표시한다.
const MAX_EDIT_DISTANCE: usize = 3000;
const CONTEXT: usize = 3;

#[derive(Clone, Copy, PartialEq)]
enum Op {
    Same,
    Delete,
    Insert,
}

pub(super) struct Diff {
    pub additions: usize,
    pub deletions: usize,
    pub text: String,
}

pub(super) fn unified(path: &str, before: Option<&str>, after: Option<&str>) -> Diff {
    let old: Vec<&str> = before.unwrap_or_default().split_inclusive('\n').collect();
    let new: Vec<&str> = after.unwrap_or_default().split_inclusive('\n').collect();
    let ops = edit_script(&old, &new);
    let header = |present: bool, side: &str| {
        if present {
            format!("{side}/{path}")
        } else {
            "/dev/null".to_string()
        }
    };
    let mut text = format!(
        "--- {}\n+++ {}\n",
        header(before.is_some(), "a"),
        header(after.is_some(), "b")
    );
    write_hunks(&mut text, &old, &new, &ops);
    Diff {
        additions: ops.iter().filter(|op| **op == Op::Insert).count(),
        deletions: ops.iter().filter(|op| **op == Op::Delete).count(),
        text,
    }
}

fn edit_script(old: &[&str], new: &[&str]) -> Vec<Op> {
    let prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let a = &old[prefix..old.len() - suffix];
    let b = &new[prefix..new.len() - suffix];
    let mut ops = vec![Op::Same; prefix];
    match myers(a, b) {
        Some(middle) => ops.extend(middle),
        None => {
            ops.extend(std::iter::repeat_n(Op::Delete, a.len()));
            ops.extend(std::iter::repeat_n(Op::Insert, b.len()));
        }
    }
    ops.extend(std::iter::repeat_n(Op::Same, suffix));
    ops
}

fn myers(a: &[&str], b: &[&str]) -> Option<Vec<Op>> {
    let (n, m) = (a.len() as isize, b.len() as isize);
    let limit = (a.len() + b.len()).min(MAX_EDIT_DISTANCE) as isize;
    // trace[d][(k + d) / 2] = d번 편집해서 대각선 k에서 도달한 가장 먼 x
    let mut trace: Vec<Vec<u32>> = Vec::new();
    for d in 0..=limit {
        let mut row = Vec::with_capacity(d as usize + 1);
        for k in (-d..=d).step_by(2) {
            let mut x = match trace.last() {
                None => 0,
                Some(previous) => {
                    let (from_k, down) = step(previous, d, k);
                    let from_x = previous[((from_k + d - 1) / 2) as usize] as isize;
                    if down {
                        from_x
                    } else {
                        from_x + 1
                    }
                }
            };
            while x < n && x - k < m && x - k >= 0 && a[x as usize] == b[(x - k) as usize] {
                x += 1;
            }
            row.push(x as u32);
            if x >= n && x - k >= m {
                return Some(backtrack(&trace, n, m, d));
            }
        }
        trace.push(row);
    }
    None
}

/// 대각선 k에 도달한 직전 대각선과 삽입(down) 여부.
fn step(previous: &[u32], d: isize, k: isize) -> (isize, bool) {
    let at = |k: isize| previous[((k + d - 1) / 2) as usize];
    if k == -d || (k != d && at(k - 1) < at(k + 1)) {
        (k + 1, true)
    } else {
        (k - 1, false)
    }
}

fn backtrack(trace: &[Vec<u32>], n: isize, m: isize, distance: isize) -> Vec<Op> {
    let (mut x, mut y) = (n, m);
    let mut ops = Vec::new();
    for d in (1..=distance).rev() {
        let previous = &trace[d as usize - 1];
        let (from_k, down) = step(previous, d, x - y);
        let from_x = previous[((from_k + d - 1) / 2) as usize] as isize;
        let from_y = from_x - from_k;
        let edit_x = if down { from_x } else { from_x + 1 };
        while x > edit_x {
            ops.push(Op::Same);
            x -= 1;
        }
        ops.push(if down { Op::Insert } else { Op::Delete });
        (x, y) = (from_x, from_y);
    }
    ops.extend(std::iter::repeat_n(Op::Same, x as usize));
    ops.reverse();
    ops
}

fn write_hunks(text: &mut String, old: &[&str], new: &[&str], ops: &[Op]) {
    let changes: Vec<usize> = (0..ops.len()).filter(|i| ops[*i] != Op::Same).collect();
    let (mut old_at, mut new_at, mut at, mut first) = (0, 0, 0, 0);
    while first < changes.len() {
        let mut last = first;
        while last + 1 < changes.len() && changes[last + 1] - changes[last] <= CONTEXT * 2 + 1 {
            last += 1;
        }
        let start = changes[first].saturating_sub(CONTEXT);
        let end = (changes[last] + CONTEXT + 1).min(ops.len());
        // hunk 사이는 모두 같은 줄이다.
        old_at += start - at;
        new_at += start - at;
        let old_count = ops[start..end]
            .iter()
            .filter(|op| **op != Op::Insert)
            .count();
        let new_count = ops[start..end]
            .iter()
            .filter(|op| **op != Op::Delete)
            .count();
        let line = |at: usize, count: usize| if count == 0 { at } else { at + 1 };
        text.push_str(&format!(
            "@@ -{},{old_count} +{},{new_count} @@\n",
            line(old_at, old_count),
            line(new_at, new_count)
        ));
        for op in &ops[start..end] {
            let (mark, value) = match op {
                Op::Same => (' ', old[old_at]),
                Op::Delete => ('-', old[old_at]),
                Op::Insert => ('+', new[new_at]),
            };
            old_at += usize::from(*op != Op::Insert);
            new_at += usize::from(*op != Op::Delete);
            text.push(mark);
            text.push_str(value);
            if !value.ends_with('\n') {
                text.push_str("\n\\ No newline at end of file\n");
            }
        }
        at = end;
        first = last + 1;
    }
}
