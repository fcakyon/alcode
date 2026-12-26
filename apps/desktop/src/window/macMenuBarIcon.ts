import * as Electron from "electron";

// Rasterized from apps/mobile-nitro/ios/ReactNitroWidgets/Assets.xcassets/T3Mark.imageset/T3Mark.svg
// (20x14 glyph centered in a 20x16 @1x canvas and 40x28 centered in 40x32 @2x).
const MAC_MENU_BAR_ICON_1X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABQAAAAQCAYAAAAWGF8bAAABBElEQVR42q3UMUsDQRQE4C9nAtFCbdU0/gNLC7GwsrERxcbGxiaNrT9BwdpGRbGxshPBysqfYinYJIpibN7BseSSXJKDhZld3rx5y9wy5W9myPkcGqgF7wVvRu1vlWabIdDDGh5C+Cz2XvsVZSViNdwGfsMnDkZxUSa4hdXARzgfdaysxN1d4Cd8YW8SwW2sBD7GcpWLz/rw68D3eK8am1RwB0uBT8bJYT3J5E3gCyzgEa1xQ75fyN08Xgo8X0NzWC+4uwp8Gn/Ac6wN7A64ssUC/8jBYXT9wWxStD7AYSudIAuXl1HcRneSx6EWtpvBu9EpHSs/78Tj0MAfvpOJOtN+vfwD4O40gP+1SgcAAAAASUVORK5CYII=";
const MAC_MENU_BAR_ICON_2X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAACgAAAAgCAYAAABgrToAAAABx0lEQVR42u3XT4iNURgG8N9MZspiFMmkGUyN/JvFXWgiCxtLKwuRaIo1sVQWbJQNslDMTCyUhb1kbSuWWBFFwigZcePaHPX19X7Tnc/ce27TvHXqfM97/jzn/c57znNYsWVufTX7DWBrgL/BPHbgJVpYjbFSu8/42MmFXU6TF8tPDGJ7+h5IbfcGba+0O1F/DXJrcD7AT+EXbi9lJOoQvBhgX3EfE9ifk+BanAvwE/iN2aXeS4sleCnA3uMhGtiTk+B6nA7wI/jTiegtlmCUea/wBLtTyUZwGCcD/Gg6Nm506jzr/4/oPcWzVN+Yk+AIpgL8WDeuunYIXguwx2n/ZSe4GYcrbg29QPBmgN3Du14gOI6DAX62m3Jr1QK+WwF2PUmlRilJhrutE7cFEqmFoaQhX1f4i6Wjcms6wC7gGw5gS06VPRGsuJmUcV9KkFbOCN4JsDP4kaI3kjNJGpgsYfOYSfXn2FRx7W2oMf8Ydlb4HqFVJjhbcSg3U/1TxWDfawboEK5W+AbRLP7iyUAyfcGDnAlRJHg38B9PUj47wX3YVfK9TfugJx7uo+kQLtoHzLU5znjaM0V70cbDfd0Ct9C//iu2vO0vaxRzkYWX8xgAAAAASUVORK5CYII=";

export function createMacMenuBarIcon(): Electron.NativeImage {
  const image = Electron.nativeImage.createEmpty();
  image.addRepresentation({
    scaleFactor: 1,
    width: 20,
    height: 16,
    buffer: Buffer.from(MAC_MENU_BAR_ICON_1X_BASE64, "base64"),
  });
  image.addRepresentation({
    scaleFactor: 2,
    width: 40,
    height: 32,
    buffer: Buffer.from(MAC_MENU_BAR_ICON_2X_BASE64, "base64"),
  });
  image.setTemplateImage(true);
  return image;
}
