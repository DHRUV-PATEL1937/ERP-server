import { Product, Contact, Document } from "../../models/index.js";
import { assert } from "../../utils/errors.js";
import { transaction, activity, totalFor, contactFor } from "./service.js";
import { sellingPrice } from "../operations/pricing.js";
import { pricedLine } from "../operations/catalogue.js";
import {SupplierDesk} from "../../models/operations.js";
export async function editDocument(req) {
  return transaction(async (session) => {
    const doc = await Document.findOne({
      _id: req.params.id,
      organization: req.tenant,
    }).session(session);
    assert(doc, 404, "Record not found");
    assert(doc.status === "draft", 409, "Only drafts can be edited");
    assert(
      req.body.expectedUpdatedAt === doc.updatedAt.toISOString(),
      409,
      "This draft changed. Reload it before saving",
    );
    const input = req.body;
    const supplier = ["purchase", "vendor-invoice"].includes(doc.kind);
    const contact = await Contact.findOne({
      _id: input.contact,
      organization: req.tenant,
      archived: false,
      kind: supplier ? "supplier" : "customer",
    }).session(session);
    assert(contact, 400, "Choose an active contact");
    const seen = new Set(),
      lines = [];
    for (const line of input.lines) {
      assert(!seen.has(line.product), 400, "Combine duplicate products");
      seen.add(line.product);
      const product = await Product.findOne({
        _id: line.product,
        organization: req.tenant,
        archived: false,
      }).session(session);
      assert(product, 400, "Choose an active product");
      if(!supplier){lines.push(await pricedLine(req.tenant,product,contact._id,line,new Date(input.deliveryDate||input.date||doc.date),session,contact._id,Boolean(req.customer)));continue;}
      lines.push({
        product: product._id,
        name: product.name,
        unit: product.unit,
        quantity: line.quantity,
        taxRate: product.taxRate ?? 0,
        price: supplier
          ? (line.price ?? product.cost)
          : await sellingPrice(
              req.tenant,
              product,
              contact._id,
              new Date(input.deliveryDate || input.date || doc.date),
              session,
            ),
      });
    }
    doc.contact = contact._id;
    doc.contactName = contact.name;
    if(doc.kind==="purchase"){const desk=input.supplierDesk?await SupplierDesk.findOne({_id:input.supplierDesk,organization:req.tenant,supplier:contact._id,archived:false}).session(session):null;assert(!input.supplierDesk||desk,400,"Choose a desk belonging to this supplier");doc.supplierDesk=desk?._id;doc.supplierDeskName=desk?.name;}
    doc.printContact = contactFor(contact);
    doc.lines = lines;
    doc.total = totalFor(lines);
    doc.notes = input.notes;
    doc.clientNotes=input.clientNotes;
    doc.deliveryDate = input.deliveryDate || doc.deliveryDate;
    doc.dueDate = input.dueDate;
    doc.events.push({action:"lines-edited",actor:req.user.name,date:new Date()});
    await doc.save({ session });
    await activity(req, `Updated draft ${doc.number}`, session);
    return doc;
  });
}
