import { describe, expect, it } from "vitest";
import { buildXlsx } from "../xlsx";

/** Le as entradas de um ZIP "stored" pelo diretorio central. */
function readZip(buf: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  const endOffset = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(endOffset + 10);
  let p = buf.readUInt32LE(endOffset + 16);
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const dataStart = localOffset + 30 + localNameLen;
    entries.set(name, buf.subarray(dataStart, dataStart + size).toString("utf8"));
    p += 46 + nameLen;
  }
  return entries;
}

describe("buildXlsx", () => {
  it("gera um pacote xlsx com as partes obrigatorias", () => {
    const zip = readZip(buildXlsx("Assinaturas ativas", ["Cliente"], [["Ana"]]));
    expect([...zip.keys()].sort()).toEqual(
      ["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml"].sort()
    );
    expect(zip.get("xl/workbook.xml")).toContain('name="Assinaturas ativas"');
  });

  it("mantem telefone e CPF como texto, numeros como numero e escapa caracteres", () => {
    const sheet = readZip(
      buildXlsx("Teste", ["Cliente", "Telefone", "CPF", "Valor"], [["João & <Cia>", "5511999990000", "012.345.678-90", 99.9]])
    ).get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr">');
    expect(sheet).toContain("João &amp; &lt;Cia&gt;");
    expect(sheet).toContain('<c r="B2" t="inlineStr"><is><t xml:space="preserve">5511999990000</t>');
    expect(sheet).toContain("012.345.678-90");
    expect(sheet).toContain('<c r="D2"><v>99.9</v></c>');
  });

  it("deixa celulas vazias sem valor e nomeia colunas alem da Z", () => {
    const headers = Array.from({ length: 28 }, (_, i) => `C${i}`);
    const sheet = readZip(buildXlsx("x", headers, [[null, "", undefined]])).get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<c r="A2"/>');
    expect(sheet).toContain('r="AB1"');
  });
});
