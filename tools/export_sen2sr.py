"""Build the browser graph without executing inference. Needs numpy, onnx, safetensors."""
import hashlib
from pathlib import Path
import sys
import urllib.request
import numpy as np
from onnx import helper as H, numpy_helper, TensorProto, save
from safetensors.numpy import load

REV = '469e9b3a049f9320ba66b3a39b9655dbd31480b3'
ROOT = f'https://huggingface.co/tacofoundation/SEN2SR/resolve/{REV}/SEN2SRLite/NonReference_RGBN_x4/'
OUT = Path(__file__).resolve().parents[1] / 'models'

def weights(name, digest):
    filename = name + '.safetensor'
    if len(sys.argv) > 1:
        raw = (Path(sys.argv[1]) / filename).read_bytes()
    else:
        with urllib.request.urlopen(ROOT + filename, timeout=120) as resp:
            raw = resp.read()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError('Unexpected source digest: ' + filename)
    return load(raw)

params = weights('model', '479aa796d5068d0b1206118ccbca27bd3223df0214db1a9b31a1e18349ed1c7e')
mask = weights('hard_constraint', 'fbad981519066387c413ead1d6af7ef3e0d2947c34147ba90163fc79ae539239')['weights']
nodes, constants = [], []

def const(name, data):
    constants.append(numpy_helper.from_array(np.asarray(data, dtype=np.float32), name))
    return name

def op(kind, *args, **attrs):
    name = kind + '_' + str(len(nodes))
    nodes.append(H.make_node(kind, list(args), [name], name=name, **attrs))
    return name

def conv(x, prefix, fuse=True):
    def layer(name):
        return [params[prefix + '.' + name + k].astype(np.float64) for k in ('weight', 'bias')]
    if fuse:
        # Conv3XC.update_params in sen2sr 0.8.5 recomputes eval_conv from trained branches.
        a, ab = layer('conv.0.')
        b, bb = layer('conv.1.')
        c, cb = layer('conv.2.')
        skip, sb = layer('sk.')
        w = np.einsum('oi,ijxy,jk->okxy', c[:,:,0,0], b, a[:,:,0,0], optimize=True)
        w[:,:,1,1] += skip[:,:,0,0]
        bias = c[:,:,0,0] @ (b.sum((2,3)) @ ab + bb) + cb + sb
    else:
        w, bias = layer('')
    return op('Conv', x, const(prefix+'.w',w), const(prefix+'.b',bias),
              pads=[w.shape[-1]//2]*4, kernel_shape=list(w.shape[2:]))

def silu(x):
    return op('Mul', x, op('Sigmoid', x))

half = const('half', .5)
feature = conv('rgbn','conv_1')
def block(index):
    prefix = f'blocks.{index}.'
    first = silu(conv(feature, prefix+'c1_r'))
    second = silu(conv(first, prefix+'c2_r'))
    third = conv(second, prefix+'c3_r')
    att = op('Sub',op('Sigmoid',third),half)
    return op('Mul',op('Add',third,feature),att), first

# The pinned implementation feeds the SAME feature to every block. Only 0 and 5
# contribute to the output. SPAB's in-place SiLU also changes its second return.
first, _ = block(0)
last, branch = block(5)
cat = op('Concat',feature,conv(last,'conv_2'),first,branch,axis=1)
pixels = conv(conv(cat,'conv_cat',False),'upsampler.0',False)
sr = op('Relu',op('DepthToSpace',pixels,blocksize=4,mode='CRD'))

# Bicubic antialias upsampling: half-pixel coordinates, Keys a=-0.5,
# truncate at image boundaries and renormalize each row.
d = np.abs((np.arange(512)[:,None]+.5)/4-.5-np.arange(128)[None,:])
u = np.where(d<1, 1-2.5*d**2+1.5*d**3, np.where(d<2, -.5*(d-1)*(d-2)**2, 0))
u /= u.sum(1,keepdims=True)
mm = lambda a,b: op('MatMul',a,b)
up = mm(mm(const('upsample',u),'rgbn'),const('upsampleT',u.T))
# HardConstraint = sr + Re(IDFT(mask * DFT(up - sr))). Shift the shared
# spectral mask once at build time. Use unitary transforms along both axes.
phase = 2*np.pi*np.outer(np.arange(512),np.arange(512))/512
C = const('cosine',np.cos(phase)/np.sqrt(512))
S = const('sine',np.sin(phase)/np.sqrt(512))
M = const('low_pass',np.fft.ifftshift(mask))
delta = op('Sub',up,sr)
a,b = mm(delta,C),mm(delta,S)
real = op('Mul',M,op('Sub',mm(C,a),mm(S,b)))
neg_imag = op('Mul',M,op('Add',mm(S,a),mm(C,b)))
r = op('Add',mm(C,real),mm(S,neg_imag))
i = op('Sub',mm(C,neg_imag),mm(S,real))
result = op('Add',sr,op('Add',mm(r,C),mm(i,S)))
def info(name,n):
    return H.make_tensor_value_info(name,TensorProto.FLOAT,[1,4,n,n])
graph = H.make_graph(nodes,'SEN2SRLite_RGBN_x4',[info('rgbn',128)],[info(result,512)],constants)
model = H.make_model(graph,opset_imports=[H.make_opsetid('',17)],ir_version=9,
                     producer_name='sentinel-studio',doc_string=ROOT+' | sen2sr 0.8.5 | CC0-1.0 weights')
OUT.mkdir(exist_ok=True)
path = OUT / 'sen2sr-lite-rgbn-x4.onnx'
save(model,path)
print(path.name,path.stat().st_size,hashlib.sha256(path.read_bytes()).hexdigest())
