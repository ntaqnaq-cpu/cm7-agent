import sys
from rembg import remove
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
img = Image.open(src)
out = remove(img)
out.save(dst)
print("BG_OK", dst)
