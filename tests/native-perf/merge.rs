//! Test-only instrumentation for a single-threaded, offline merge. This module
//! is added to a scratch copy by native-perf.ps1, never to a shipped binary.
use super::*;
#[path = "reference.rs"]
mod reference;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::time::Instant;

struct Trace;
#[global_allocator]
static ALLOC: Trace = Trace;
static COUNT: AtomicBool = AtomicBool::new(false);
static BYTES: AtomicUsize = AtomicUsize::new(0);
static CALLS: AtomicUsize = AtomicUsize::new(0);
fn count(size: usize) {
    if COUNT.load(Relaxed) {
        CALLS.fetch_add(1, Relaxed);
        BYTES.fetch_add(size, Relaxed);
    }
}
// SAFETY: all requests, layouts and pointers are passed unchanged to System.
unsafe impl GlobalAlloc for Trace {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count(layout.size());
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count(layout.size());
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, p: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        count(size);
        unsafe { System.realloc(p, layout, size) }
    }
    unsafe fn dealloc(&self, p: *mut u8, layout: Layout) {
        unsafe { System.dealloc(p, layout) }
    }
}

#[test]
#[ignore]
fn merge_cost() {
    let mut doc = json!({"format":1,"devices":{}});
    let id = Uuid::from_u128(1);
    let mut input = json!({});
    for n in 1..=5 {
        let start = (n - 1) * 100;
        let mut data = json!({});
        for cat in ["bookmarks", "history", "tabs"] {
            data[cat] = Value::Array(
                (start..start + 500)
                    .map(|i| {
                        json!({
                            "url":format!("https://test.invalid/{i}"),
                            "title":format!("Article n°{i}"),
                            "path":["Lecture","À classer"],
                            "source":n
                        })
                    })
                    .collect(),
            );
        }
        if n == 1 {
            input = data.clone();
        }
        doc["devices"][Uuid::from_u128(n).to_string()] = json!({"at":n,"content":data});
    }
    let request =
        json!({"provider":"microsoft","categories":["bookmarks","history","tabs"],"data":input});
    let dir = tempfile::tempdir().unwrap();
    let mut times = [Vec::new(), Vec::new()];
    let mut bytes = [0; 2];
    let mut calls = [0; 2];
    let mut expected = None;
    for pass in 0..28 {
        let sample = pass / 2;
        // Alternate the order AB, BA. Warm up and count allocations outside
        // of the twelve timed comparisons.
        let version = (pass % 2) ^ (sample % 2);
        let mut pull = Some(json!({"data":doc,"version":"test"}));
        if sample == 1 {
            BYTES.store(0, Relaxed);
            CALLS.store(0, Relaxed);
            COUNT.store(true, Relaxed);
        }
        let transport = |_: &Path, message: &Value| -> Result<Value, String> {
            assert_eq!(
                message["op"], "pull",
                "Unexpected write for identical local data"
            );
            Ok(pull.take().unwrap())
        };
        let start = Instant::now();
        let reply = if version == 0 {
            reference::exchange_using(dir.path(), id, &request, transport)
        } else {
            exchange_using(dir.path(), id, &request, transport)
        }
        .unwrap();
        let elapsed = start.elapsed().as_micros();
        COUNT.store(false, Relaxed);
        if sample == 1 {
            bytes[version] = BYTES.load(Relaxed);
            calls[version] = CALLS.load(Relaxed);
        } else if sample > 1 {
            times[version].push(elapsed);
        }
        if let Some(first) = &expected {
            assert_eq!(first, &reply);
        } else {
            expected = Some(reply.clone());
        }
        for cat in ["bookmarks", "history", "tabs"] {
            let rows = reply[cat].as_array().unwrap();
            assert_eq!(rows.len(), 800);
            for (index, row) in rows.iter().enumerate() {
                let (i, origin) = if index < 500 {
                    (index + 400, 5)
                } else {
                    let device = 4 - (index - 500) / 100;
                    ((device - 1) * 100 + (index - 500) % 100, device)
                };
                assert_eq!(row["url"], format!("https://test.invalid/{i}"));
                assert_eq!(row["source"], origin);
            }
        }
    }
    println!(
        "PERF_RESULT {}",
        json!({"order":["reference","candidate"],"devices":5,"rows":7500,"returned":2400,
        "allocation_bytes_requested":bytes,"allocations":calls,"elapsed_us":times})
    );
}
