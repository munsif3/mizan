import { askPhone, onPhone, PhoneError } from "./phone";

/** Hand someone a file to keep. False means they closed the phone's save screen without saving. */
export async function saveTextFile(name: string, text: string, type: string): Promise<boolean> {
  if (onPhone()) {
    try {
      await askPhone("save", { name, text });
      return true;
    } catch (error) {
      if (error instanceof PhoneError && error.reason === "cancelled") return false;
      throw new Error("The phone could not save that file. Try another folder.");
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
  return true;
}
