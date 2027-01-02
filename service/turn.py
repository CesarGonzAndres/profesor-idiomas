# Detector de fin de turno (Smart Turn v3, de Pipecat, licencia BSD-2): por cómo suena la frase, ¿terminaste o sigues pensando?
# Uso: python turn.py modelo.onnx puerto   ·   POST con un WAV mono de 16 kHz devuelve {"p": probabilidad de que terminó}
import io, json, sys, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np
import onnxruntime as ort

# Mismas características que el WhisperFeatureExtractor de 8 s con el que se entrenó (sin necesitar transformers)
def _hz2mel(f):
    f=np.asarray(f,dtype=np.float64)
    return np.where(f<1000, f*3/200, 15+np.log(np.maximum(f,1000)/1000)*(27/np.log(6.4)))
def _mel2hz(m): return np.where(m<15, m*200/3, 1000*np.exp((m-15)*(np.log(6.4)/27)))
def _filters():
    pts=_mel2hz(np.linspace(_hz2mel(0),_hz2mel(8000),82)); f=np.linspace(0,8000,201)
    up=(f[None,:]-pts[:-2,None])/(pts[1:-1]-pts[:-2])[:,None]; down=(pts[2:,None]-f[None,:])/(pts[2:]-pts[1:-1])[:,None]
    return np.maximum(0,np.minimum(up,down))*(2/(pts[2:]-pts[:-2]))[:,None]
MEL=_filters(); WIN=np.hanning(401)[:-1]
def features(a):
    n=8*16000
    a=a[-n:] if len(a)>n else np.pad(a,(n-len(a),0))
    a=(a-a.mean())/np.sqrt(a.var()+1e-7)
    x=np.pad(a.astype(np.float64),200,mode='reflect')
    fr=np.lib.stride_tricks.sliding_window_view(x,400)[::160][:-1]
    p=np.abs(np.fft.rfft(fr*WIN,axis=1))**2
    s=np.log10(np.maximum(MEL@p.T,1e-10)); s=np.maximum(s,s.max()-8)
    return ((s+4)/4).astype(np.float32)[None]

opts = ort.SessionOptions()
opts.intra_op_num_threads = 1
session = ort.InferenceSession(sys.argv[1], sess_options=opts)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200, {'ok': True})

    def do_POST(self):
        try:
            data = self.rfile.read(min(int(self.headers.get('content-length', 0)), 2_000_000))
            with wave.open(io.BytesIO(data)) as w:
                audio = np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').astype(np.float32) / 32768
            # se deja como mucho 0,2 s de silencio al final, como al entrenarlo
            loud = np.nonzero(np.abs(audio) > 0.01)[0]
            if len(loud):
                audio = audio[:loud[-1] + 3200]
            self.reply(200, {'p': float(session.run(None, {'input_features': features(audio)})[0].ravel()[0])})
        except Exception as e:
            self.reply(400, {'error': str(e)[:200]})

ThreadingHTTPServer(('127.0.0.1', int(sys.argv[2])), Handler).serve_forever()
