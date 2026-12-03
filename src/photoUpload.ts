import { DiaryError } from './model'

const extensions = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']])
export const photoMimeTypes = Array.from(extensions.keys())
export const maxPhotoInputMb = 25
const maxEdge = 640
const keepOriginalBelow = 256 * 1024

export function photoExtension(photo: Blob) {
  const extension = extensions.get(photo.type)
  if (!extension || photo.size > 5 * 1024 * 1024) throw new DiaryError('Das vorbereitete Bild muss ein JPG, PNG oder WebP bis 5 MB sein.')
  return extension
}

export async function preparePhoto(file: File): Promise<File> {
  if (!photoMimeTypes.includes(file.type) || file.size > maxPhotoInputMb * 1024 * 1024) {
    throw new DiaryError(`Wähle ein JPG-, PNG- oder WebP-Bild bis ${maxPhotoInputMb} MB.`)
  }
  const url = URL.createObjectURL(file)
  let canvas: HTMLCanvasElement | undefined
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const longerSide = Math.max(image.naturalWidth, image.naturalHeight)
    if (longerSide <= maxEdge && file.size <= keepOriginalBelow) return file

    const scale = Math.min(1, maxEdge / longerSide)
    const output = document.createElement('canvas')
    canvas = output
    output.width = Math.max(1, Math.round(image.naturalWidth * scale))
    output.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = output.getContext('2d')
    if (!context) throw new DiaryError('Das Bild konnte nicht vorbereitet werden.')
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, output.width, output.height)

    // Keep transparency for PNG/WebP. Browsers without a WebP encoder return PNG.
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'
    const resized = await new Promise<Blob | null>(resolve => output.toBlob(resolve, type, 0.82))
    if (!resized) throw new DiaryError('Das Bild konnte nicht verkleinert werden.')
    if (scale === 1 && resized.size >= file.size && file.size <= 5 * 1024 * 1024) return file
    const name = file.name.replace(/\.[^.]*$/, '') || 'foto'
    return new File([resized], name + '.' + photoExtension(resized), { type: resized.type })
  } finally {
    URL.revokeObjectURL(url)
    if (canvas) canvas.width = canvas.height = 0
  }
}
