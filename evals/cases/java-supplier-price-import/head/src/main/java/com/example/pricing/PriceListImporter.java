package com.example.pricing;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.parsers.ParserConfigurationException;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;
import org.xml.sax.SAXException;

/** Applies the price lists that suppliers upload in the supplier portal. */
public class PriceListImporter {

    public record PriceUpdate(String sku, BigDecimal unitPrice) {}

    /** Shown to the supplier after an upload. */
    public record ImportResult(int updated, List<String> unknownSkus) {}

    private final CatalogRepository catalog;

    public PriceListImporter(CatalogRepository catalog) {
        this.catalog = Objects.requireNonNull(catalog, "catalog");
    }

    /** A header line, then one {@code sku,unit_price} line per item. */
    public ImportResult importCsv(String supplierId, InputStream csv) throws IOException {
        List<PriceUpdate> updates = new ArrayList<>();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(csv, StandardCharsets.UTF_8))) {
            reader.readLine(); // header
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.isBlank()) {
                    continue;
                }
                String[] fields = line.split(",", -1);
                if (fields.length != 2) {
                    throw new InvalidPriceListException("Expected sku,unit_price but got: " + line);
                }
                updates.add(new PriceUpdate(fields[0].trim(), parsePrice(fields[1].trim())));
            }
        }
        return apply(supplierId, updates);
    }

    /**
     * The XML export of supplier ERPs: a {@code priceList} root element with one {@code item}
     * per SKU, each holding a {@code sku} and a {@code unitPrice} element.
     */
    public ImportResult importXml(String supplierId, InputStream xml) throws IOException {
        Document document;
        try {
            DocumentBuilder builder = DocumentBuilderFactory.newInstance().newDocumentBuilder();
            document = builder.parse(xml);
        } catch (ParserConfigurationException | SAXException e) {
            throw new InvalidPriceListException("Not a readable XML price list: " + e.getMessage(), e);
        }

        Element root = document.getDocumentElement();
        if (!root.getTagName().equals("priceList")) {
            throw new InvalidPriceListException("Expected a priceList element but got: " + root.getTagName());
        }
        List<PriceUpdate> updates = new ArrayList<>();
        NodeList items = root.getElementsByTagName("item");
        for (int i = 0; i < items.getLength(); i++) {
            Element item = (Element) items.item(i);
            updates.add(new PriceUpdate(childText(item, "sku"), parsePrice(childText(item, "unitPrice"))));
        }
        return apply(supplierId, updates);
    }

    private static String childText(Element item, String name) {
        NodeList matches = item.getElementsByTagName(name);
        if (matches.getLength() != 1) {
            throw new InvalidPriceListException("Each item needs exactly one " + name + " element");
        }
        return matches.item(0).getTextContent().trim();
    }

    private ImportResult apply(String supplierId, List<PriceUpdate> updates) {
        int updated = 0;
        List<String> unknownSkus = new ArrayList<>();
        for (PriceUpdate update : updates) {
            if (catalog.updateSupplierPrice(supplierId, update.sku(), update.unitPrice())) {
                updated++;
            } else {
                unknownSkus.add(update.sku());
            }
        }
        return new ImportResult(updated, List.copyOf(unknownSkus));
    }

    private static BigDecimal parsePrice(String text) {
        BigDecimal price;
        try {
            price = new BigDecimal(text);
        } catch (NumberFormatException e) {
            throw new InvalidPriceListException("Not a unit price: " + text, e);
        }
        if (price.signum() < 0) {
            throw new InvalidPriceListException("Negative unit price: " + text);
        }
        return price;
    }
}
