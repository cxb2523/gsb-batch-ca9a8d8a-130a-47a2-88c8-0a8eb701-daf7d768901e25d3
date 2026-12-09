"""stitch.py <out.mp4> <title> <recDir1> <recDir2> ...

Joins several segment recordings (each a run.mjs --mode rec output dir with edl.json, audio.wav, audio.json
and video.mkv) into one continuous, A/V-aligned film:

  * every segment's video is verified against its own edl.json (frame count must match exactly),
  * the videos are concatenated frame-exactly (same encoder settings, stream copy),
  * each segment's audio is cut to its captured spans on exact frame boundaries (assemble.py rules),
    with the same 6 ms fades at every seam, including the joins between segments,
  * the joined audio is leveled and muxed with the joined video.

Also writes <out>.edl.json: the global frame-segment list and the event timeline of the stitched film,
so the result can be checked frame by frame against the per-segment records.
"""
import json, os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import assemble as A


def plan(recs, count_frames=A.count_frames):
    """Load every segment recording, verify it, and compute the stitched film plan:
    (fps, total_frames, global segment list, global event timeline, joined audio, video list).
    count_frames=None skips the video check (unit tests)."""
    segs_all = []      # global segment records
    events_all = []    # global event records
    audio_parts = []
    videos = []
    gframe = 0         # global film frame counter
    fps = None
    for ri, rec in enumerate(recs):
        edl, t0, pcm, efps, spf = A.load_rec(rec)
        if not edl.get('complete', False):
            sys.exit('%s: edl.json is incomplete (run was interrupted) - re-record this segment' % rec)
        if fps is None:
            fps = efps
        elif efps != fps:
            sys.exit('%s: fps %d does not match earlier segments (%d)' % (rec, efps, fps))
        video = os.path.join(rec, 'video.mkv')
        total = sum(s['frames'] for s in edl['segs'])
        if count_frames is not None:
            n = count_frames(video)
            print('%s: segments %d, frames %d (%.2f s) | video frames %d' % (rec, len(edl['segs']), total, total / fps, n))
            if n != total:
                sys.exit('frame count mismatch in %s: video %d vs edl %d' % (rec, n, total))

        # audio for this segment, faded at both ends so segment joins get the same seam treatment as cuts
        audio, chunks = A.cut_audio(pcm, t0, edl['segs'], spf, fade_first=ri > 0, fade_last=ri < len(recs) - 1,
                                    label='run%d ' % ri)
        audio_parts.append(audio)
        videos.append(video)

        # global segment records + event timeline (events keep their film time across the join)
        for (start, frames), s in zip(chunks, edl['segs']):
            segs_all.append({'g0': gframe + start, 'frames': frames, 'ch': s.get('ch', ''), 'run': ri, 'v0': s['v0']})
        run_events = []
        for e in edl.get('events', []):
            hit = None
            if 'f' in e and edl['segs'] and 'f0' in edl['segs'][0]:
                # frame-exact: event frame index vs segment start frame
                for (start, frames), s in zip(chunks, edl['segs']):
                    if s['f0'] <= e['f'] < s['f0'] + frames:
                        hit = start + (e['f'] - s['f0'])
                        break
                if hit is None:  # event happened in a cut region: pin it to the nearest following frame
                    nxt = [start for (start, frames), s in zip(chunks, edl['segs']) if s['f0'] > e['f']]
                    hit = nxt[0] if nxt else chunks[-1][0] + chunks[-1][1]
            else:
                # legacy edl without frame indices: fall back to virtual-clock matching
                vms = e['t'] * 1000.0
                for (start, frames), s in zip(chunks, edl['segs']):
                    if s['v0'] - 1e-6 <= vms < s['v0'] + frames * (1000.0 / fps) - 1e-6:
                        hit = start + (vms - s['v0']) / (1000.0 / fps)
                        break
                if hit is None:
                    nxt = [start for (start, frames), s in zip(chunks, edl['segs']) if s['v0'] > vms]
                    hit = nxt[0] if nxt else chunks[-1][0] + chunks[-1][1]
            run_events.append({'t': round((gframe + hit) / fps, 3), 'm': e['m'], 'run': ri})
        events_all.extend(run_events)
        gframe += total

    if not segs_all:
        sys.exit('no captured frames in any segment')
    return {'fps': fps, 'frames': gframe, 'segs': segs_all, 'events': events_all,
            'audio': np.concatenate(audio_parts), 'videos': videos}


def main(argv):
    if len(argv) < 4:
        sys.exit(__doc__)
    out, title, recs = argv[1], argv[2], argv[3:]
    work = os.path.dirname(os.path.abspath(out)) or '.'
    os.makedirs(work, exist_ok=True)

    p = plan(recs)
    fps, gframe = p['fps'], p['frames']
    print('stitched: %d runs, %d frames (%.2f s), audio %.3f s' % (len(recs), gframe, gframe / fps, len(p['audio']) / A.SR))

    # ---- join the videos (identical encoder settings -> stream copy) ----
    lst = os.path.join(work, 'stitch.concat.txt')
    with open(lst, 'w') as f:
        for v in p['videos']:
            f.write("file '%s'\n" % os.path.abspath(v).replace('\\', '/').replace("'", "'\\''"))
    joined = os.path.join(work, 'stitch.joined.mkv')
    r = A.run(['-y', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', joined])
    if r.returncode:
        print(r.stderr[-2000:])
        sys.exit('video concat failed')
    n = A.count_frames(joined)
    if n != gframe:
        os.unlink(joined)
        sys.exit('joined video has %d frames, expected %d' % (n, gframe))
    os.unlink(lst)

    # ---- level + mux ----
    norm = A.level(p['audio'], work, tag='.stitch')
    A.mux(joined, norm, out, title)
    os.unlink(joined)

    # ---- verifiable record of the stitched film ----
    rec_out = os.path.splitext(out)[0] + '.edl.json'
    with open(rec_out, 'w') as f:
        json.dump({'fps': fps, 'frames': gframe, 'runs': [os.path.abspath(r) for r in recs],
                   'segs': p['segs'], 'events': p['events']}, f, indent=1)
    print('record:', rec_out, '(%d segments, %d events)' % (len(p['segs']), len(p['events'])))


if __name__ == '__main__':
    main(sys.argv)
