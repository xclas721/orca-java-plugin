package demo;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import demo.model.Person;
import org.junit.jupiter.api.Disabled;
import org.junit.jupiter.api.Test;

class GreeterTest {
    @Test
    void greetsByNameAndAge() {
        Person person = new Person();
        person.setName("Orca");
        person.setAge(3);
        assertEquals("Hello, Orca (3)", new Greeter().greet(person));
    }

    @Test
    void greetingMentionsTheName() {
        Person person = new Person();
        person.setName("Ada");
        assertTrue(new Greeter().greet(person).contains("Ada"));
    }

    @Test
    @Disabled("not implemented yet")
    void greetsInOtherLanguages() {
    }
}
